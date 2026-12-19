import { TraktApi } from '@apis/TraktApi';
import { Shared } from '@common/Shared';
import { createScrobbleItem, ScrobbleItem } from '@models/Item';
import { TraktScrobbleItem } from '@models/TraktItem';

export interface TraktScrobbleData {
	movie?: {
		ids: {
			trakt: number;
		};
	};
	episode?: {
		ids: {
			trakt: number;
		};
	};
	progress: number;
}

/**
 * Raised when Trakt accepted a scrobble transition but persisting or publishing
 * the local state afterwards failed.
 */
export class TraktPersistenceError extends Error {
	readonly originalError: unknown;

	constructor(originalError: unknown) {
		super(originalError instanceof Error ? originalError.message : String(originalError));
		this.name = 'TraktPersistenceError';
		this.originalError = originalError;
	}
}

class _TraktScrobble extends TraktApi {
	START: number;
	PAUSE: number;
	STOP: number;

	paths: Record<number, string>;

	constructor() {
		super();

		this.START = 1;
		this.PAUSE = 2;
		this.STOP = 3;

		this.paths = {
			[this.START]: '/start',
			[this.PAUSE]: '/pause',
			[this.STOP]: '/stop',
		};
	}

	async start(item: ScrobbleItem): Promise<void> {
		if (!item.trakt) {
			return;
		}
		await this.send(item.trakt, this.START);
		try {
			await this.persistStarted(item);
		} catch (err) {
			throw new TraktPersistenceError(err);
		}
	}

	async pause(item: ScrobbleItem): Promise<void> {
		if (!item.trakt) {
			return;
		}
		await this.send(item.trakt, this.PAUSE);
		try {
			await this.persistPaused();
		} catch (err) {
			throw new TraktPersistenceError(err);
		}
	}

	async stop(item?: ScrobbleItem): Promise<void> {
		const { scrobblingDetails } = await Shared.storage.get('scrobblingDetails');
		if (!scrobblingDetails) {
			return;
		}
		if (Shared.tabId !== null && scrobblingDetails.tabId !== Shared.tabId) {
			return;
		}
		if (!item) {
			item = createScrobbleItem(scrobblingDetails.item);
		}
		if (!item) {
			return;
		}
		if (item.trakt) {
			try {
				await this.send(item.trakt, this.STOP);
			} catch (_err) {
				// The failure was already reported. Clear the local details anyway so playback
				// leaving the page does not leave a stale scrobble behind.
			}
		}
		await Shared.storage.remove('scrobblingDetails', false);
		await Shared.events.dispatch('SCROBBLE_STOP', null, scrobblingDetails);
	}

	/**
	 * Retries only the local persistence step after Trakt already accepted a transition.
	 */
	async retryPersistence(item: ScrobbleItem, paused: boolean): Promise<void> {
		if (paused) {
			await this.persistPaused();
		} else {
			await this.persistStarted(item);
		}
	}

	private async persistStarted(item: ScrobbleItem): Promise<void> {
		let { scrobblingDetails } = await Shared.storage.get('scrobblingDetails');
		if (scrobblingDetails?.tabId === Shared.tabId) {
			scrobblingDetails.item = item.save();
			scrobblingDetails.isPaused = false;
		} else {
			scrobblingDetails = {
				item: item.save(),
				tabId: Shared.tabId,
				isPaused: false,
			};
		}
		await Shared.storage.set({ scrobblingDetails }, false);
		await Shared.events.dispatch('SCROBBLE_START', null, scrobblingDetails);
	}

	private async persistPaused(): Promise<void> {
		const { scrobblingDetails } = await Shared.storage.get('scrobblingDetails');
		if (!scrobblingDetails || (Shared.tabId !== null && scrobblingDetails.tabId !== Shared.tabId)) {
			return;
		}
		scrobblingDetails.isPaused = true;
		await Shared.storage.set({ scrobblingDetails }, false);
		await Shared.events.dispatch('SCROBBLE_PAUSE', null, scrobblingDetails);
	}

	async send(item: TraktScrobbleItem, scrobbleType: number): Promise<void> {
		const path = this.paths[scrobbleType];
		const data: TraktScrobbleData = {
			[item.type]: {
				ids: {
					trakt: item.id,
				},
			},
			progress: item.progress,
		};
		try {
			await this.activate();
			await this.requests.send({
				url: `${this.SCROBBLE_URL}${path}`,
				method: 'POST',
				body: data,
			});
		} catch (err) {
			if (Shared.errors.validate(err)) {
				try {
					await Shared.events.dispatch('SCROBBLE_ERROR', null, {
						item: item.save(),
						scrobbleType,
						error: err,
					});
				} catch (dispatchError) {
					Shared.errors.log(
						'Failed to dispatch scrobble error.',
						dispatchError instanceof Error ? dispatchError : new Error(String(dispatchError))
					);
				}
			}
			throw err;
		}
		try {
			await Shared.events.dispatch('SCROBBLE_SUCCESS', null, {
				item: item.save(),
				scrobbleType,
			});
		} catch (err) {
			// Trakt already accepted the transition; a notification failure must not make the
			// poller retry the request as if the transition itself had failed.
			Shared.errors.log(
				'Failed to dispatch scrobble success.',
				err instanceof Error ? err : new Error(String(err))
			);
		}
	}
}

export const TraktScrobble = new _TraktScrobble();
