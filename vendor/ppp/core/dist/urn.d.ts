export interface PppUrn {
    peerId: string;
    itemId: string;
    episodeId?: string;
}
export declare function buildUrn(peerId: string, itemId: string, episodeId?: string): string;
export declare function parseUrn(input: string): PppUrn | null;
export declare function isPppUrn(input: string): boolean;
//# sourceMappingURL=urn.d.ts.map