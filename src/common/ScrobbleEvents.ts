import { TraktPersistenceError } from '@apis/TraktScrobble';
import { ServiceApi } from '@apis/ServiceApi';
import { StorageOptionsChangeData } from '@common/Events';
import { getScrobbleController, ScrobbleController } from '@common/ScrobbleController';
import { ScrobbleParser } from '@common/ScrobbleParser';
import { Shared } from '@common/Shared';

export interface ScrobbleEventsOptions {
	/**
	 * How frequently to check for changes, in seconds.
	 *
	 * *Default:* `0.5`
	 */
	checkFrequency: number;
}

const scrobbleEvents = new Map<string, ScrobbleEvents>();

export const getScrobbleEvents = (id: string): ScrobbleEvents => {
	if (!scrobbleEvents.has(id)) {
		const controller = getScrobbleController(id);
		scrobbleEvents.set(id, new ScrobbleEvents(controller));
	}
	const events = scrobbleEvents.get(id);
	if (!events) {
		throw new Error(`Scrobble events not registered for ${id}`);
	}
	return events;
};

export class ScrobbleEvents {
	private static readonly ACTION_RETRY_INTERVAL = 5 * 1e3;

	readonly api: ServiceApi;
	readonly parser: ScrobbleParser;
	readonly controller: ScrobbleController;
	readonly options: Readonly<ScrobbleEventsOptions>;
	protected changeListenerId: number | null = null;
	protected url = '';
	protected playbackStarted = false;
	/**
	 * The last playback state that Trakt acknowledged. Local storage updates are tracked
	 * separately, so a failed storage write cannot hide an already accepted transition.
	 */
	protected isPaused = true;
	protected progress = 0.0;
	private lastActionErrorAt = 0;
	private pendingStorageUpdate = false;
	private pollingSession = 0;
	private hasAddedListeners = false;

	constructor(controller: ScrobbleController, options: Partial<ScrobbleEventsOptions> = {}) {
		this.controller = controller;
		this.parser = this.controller.parser;
		this.api = this.parser.api;
		this.options = Object.freeze({
			...this.getDefaultOptions(),
			...options,
		});
	}

	protected getDefaultOptions(): ScrobbleEventsOptions {
		return {
			checkFrequency: 0.5,
		};
	}

	protected getLocation(): string {
		return window.location.href;
	}

	init(): void {
		this.checkListeners();
		Shared.events.subscribe('STORAGE_OPTIONS_CHANGE', null, this.onStorageOptionsChange);
	}

	onStorageOptionsChange = (data: StorageOptionsChangeData): void => {
		const serviceOption = data.options?.services?.[this.api.id];
		if (serviceOption && 'scrobble' in serviceOption) {
			this.checkListeners();
		}
	};

	checkListeners(): void {
		const { scrobble } = Shared.storage.options?.services?.[this.api.id] ?? {};
		if (scrobble && !this.hasAddedListeners) {
			this.hasAddedListeners = true;
			this.pollingSession += 1;
			void this.checkForChanges(this.pollingSession);
			if (this.parser.onClick) {
				document.addEventListener('click', this.parser.onClick, true);
			}
		} else if (!scrobble && this.hasAddedListeners) {
			this.pollingSession += 1;
			if (this.changeListenerId !== null) {
				window.clearTimeout(this.changeListenerId);
				this.changeListenerId = null;
			}
			if (this.parser.onClick) {
				document.removeEventListener('click', this.parser.onClick, true);
			}
			this.hasAddedListeners = false;
		}
	}

	protected async checkForChanges(session: number): Promise<void> {
		if (session !== this.pollingSession) {
			return;
		}
		try {
			const newUrl = this.getLocation();
			if (this.url !== newUrl) {
				const oldUrl = this.url;
				try {
					await this.onUrlChange(oldUrl, newUrl);
				} finally {
					this.url = newUrl;
				}
			}

			const playback = await this.parser.parsePlayback();
			if (playback) {
				const newProgress = playback.progress;
				if (this.progress !== newProgress) {
					await this.controller.updateProgress(newProgress);
					this.progress = newProgress;
				}

				const now = Date.now();
				const canRetry = now - this.lastActionErrorAt >= ScrobbleEvents.ACTION_RETRY_INTERVAL;
				const desiredPaused = playback.isPaused;

				if (desiredPaused !== this.isPaused) {
					if (canRetry) {
						let hasTransitioned = false;
						try {
							if (desiredPaused) {
								await this.controller.pauseScrobble();
								this.isPaused = true;
								hasTransitioned = true;
							} else {
								hasTransitioned = await this.controller.startScrobble();
								if (hasTransitioned) {
									this.isPaused = false;
								}
							}
						} catch (err) {
							if (err instanceof TraktPersistenceError) {
								// Trakt already applied the transition, but the local state update failed.
								// Remember the acknowledged state and retry only the storage update.
								this.isPaused = desiredPaused;
								this.pendingStorageUpdate = true;
							}
							Shared.errors.log(
								'Failed to update scrobble state.',
								err instanceof Error ? err : new Error(String(err))
							);
						}
						if (hasTransitioned) {
							this.pendingStorageUpdate = false;
							this.lastActionErrorAt = 0;
						} else {
							// Measure the cooldown after the attempt fails, not from before the request.
							this.lastActionErrorAt = Date.now();
						}
					}
				} else if (this.pendingStorageUpdate && canRetry) {
					try {
						await this.controller.retryScrobblePersistence(desiredPaused);
						this.pendingStorageUpdate = false;
						this.lastActionErrorAt = 0;
					} catch (err) {
						this.lastActionErrorAt = Date.now();
						Shared.errors.log(
							'Failed to persist scrobble state.',
							err instanceof Error ? err : new Error(String(err))
						);
					}
				}

				this.playbackStarted = true;
			} else if (this.playbackStarted || this.parser.getItem()) {
				try {
					await this.controller.stopScrobble();
				} finally {
					this.playbackStarted = false;
					this.isPaused = true;
					this.progress = 0.0;
					this.lastActionErrorAt = 0;
					this.pendingStorageUpdate = false;
				}
			}
		} catch (err) {
			Shared.errors.log(
				'Failed to check for playback changes.',
				err instanceof Error ? err : new Error(String(err))
			);
		} finally {
			// Only a tick belonging to the currently enabled polling session may arm another tick.
			if (session === this.pollingSession) {
				this.changeListenerId = window.setTimeout(
					() => void this.checkForChanges(session),
					this.options.checkFrequency * 1e3
				);
			}
		}
	}

	protected async onUrlChange(oldUrl: string, newUrl: string): Promise<void> {
		if (!this.parser.options.watchingUrlRegex) {
			return;
		}

		const wasWatching = this.parser.options.watchingUrlRegex.test(oldUrl);
		const isWatching = this.parser.options.watchingUrlRegex.test(newUrl);
		try {
			if (wasWatching) {
				await this.controller.stopScrobble();
			}
		} finally {
			this.playbackStarted = isWatching;
			this.isPaused = true;
			this.progress = 0.0;
			this.lastActionErrorAt = 0;
			this.pendingStorageUpdate = false;
		}
	}
}
