import { NrkApi } from '@/nrk/NrkApi';
import { ScrobbleParser } from '@common/ScrobbleParser';

class _NrkParser extends ScrobbleParser {
	constructor() {
		// NRK renders its player as a <tv-player> custom element; its CSS classes are generic layout classes.
		super(NrkApi, { videoPlayerSelector: 'tv-player video' });
	}

	/**
	 * Fallback for when NRK's player session (`nrk-item-id`) is unavailable: <tv-player> exposes the
	 * playing program in its `src` attribute, e.g. `nrk:program:MSUE12000123`.
	 */
	protected parseItemIdFromDom(): string | null {
		const src = document.querySelector('tv-player')?.getAttribute('src');
		return src?.match(/^nrk:program:(?<id>[^:]+)$/)?.groups?.id ?? null;
	}
}

export const NrkParser = new _NrkParser();
