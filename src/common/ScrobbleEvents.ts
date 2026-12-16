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
	protected isPaused = true;
	protected progress = 0.0;
	private lastActionErrorAt = 0;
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
		const { scrobble } = Shared.storage.options.services[this.api.id];
		if (scrobble && !this.hasAddedListeners) {
			void this.checkForChanges();
			if (this.parser.onClick) {
				document.addEventListener('click', this.parser.onClick, true);
			}
			this.hasAddedListeners = true;
		} else if (!scrobble && this.hasAddedListeners) {
			if (this.changeListenerId !== null) {
				window.clearTimeout(this.changeListenerId);
				this.changeListenerId = null;
			}
			if (this.parser.onClick) {
				document.removeEventListener('click', this.parser.onClick);
			}
			this.hasAddedListeners = false;
		}
	}

	protected async checkForChanges(): Promise<void> {
		try {
			const newUrl = this.getLocation();
			if (this.url !== newUrl) {
				await this.onUrlChange(this.url, newUrl);
				this.url = newUrl;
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
				try {
					if (playback.isPaused && !this.isPaused) {
						await this.controller.pauseScrobble();
						this.isPaused = true;
						this.lastActionErrorAt = 0;
					} else if (!playback.isPaused && this.isPaused && canRetry) {
						const hasStarted = await this.controller.startScrobble();
						if (hasStarted) {
							this.isPaused = false;
							this.lastActionErrorAt = 0;
						} else {
							// The item is still being resolved, so try again after the retry delay.
							this.lastActionErrorAt = now;
						}
					}
				} catch (_err) {
					// Keep the previous state so the next tick retries the failed transition instead
					// of treating playback as already started/paused.
					this.lastActionErrorAt = now;
				}
				this.playbackStarted = true;
			} else if (this.playbackStarted) {
				await this.controller.stopScrobble();
				this.playbackStarted = false;
				this.isPaused = true;
				this.progress = 0.0;
			}
		} finally {
			this.changeListenerId = window.setTimeout(
				() => void this.checkForChanges(),
				this.options.checkFrequency * 1e3
			);
		}
	}

	protected async onUrlChange(oldUrl: string, newUrl: string): Promise<void> {
		if (!this.parser.options.watchingUrlRegex) {
			return;
		}

		if (this.parser.options.watchingUrlRegex.test(oldUrl)) {
			await this.controller.stopScrobble();
			this.playbackStarted = false;
		}

		if (this.parser.options.watchingUrlRegex.test(newUrl)) {
			this.playbackStarted = true;
		}

		this.isPaused = true;
		this.progress = 0.0;
	}
}
