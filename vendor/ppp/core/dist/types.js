/** Capabilities where retrying another peer cannot corrupt state. */
export const CROSS_PEER_CAPABILITIES = ['home', 'feed', 'catalog', 'search'];
export const DEFAULT_TIMEOUTS = {
    endpoints: 8000,
    home: 8000,
    feed: 10000,
    catalog: 10000,
    search: 8000,
    detail: 8000,
    media: 5000,
    comments: 8000,
};
//# sourceMappingURL=types.js.map