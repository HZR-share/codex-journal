// Model names are display data, never a product catalogue. Match the private
// ingestion limit. Do not expose accidental paths, credentials or control text.
export function validModelName(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= 100
        && value === value.trim()
        && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)
        && !/[<>\\]|:\/\/|www\.|(?:^|[\s(=])(?:[a-z]:\/|\/|~\/)|(?:^|\/)\.{1,2}(?:\/|$)|[^\s@]+@[^\s@]+\.[^\s@]+|\bbearer\s+|(?:api[_-]?key|access[_-]?token|password|secret|authorization)\s*[:=]|(?:sk-|hf_)[\w-]{16,}|gh[pousr]_|github_pat_|appgprj_|(?:thread|session|device)[-_:]\S+|\b[0-9a-f]{24,}\b|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/iu.test(value.normalize('NFKC'));
}

export type ModelUsage={name:string;tokens:number;usdPico:string;unpricedTokens:number};
