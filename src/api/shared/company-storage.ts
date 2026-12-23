let companyId: string | null = null;

export function setCompanyStorageScope(id: string | null): void {
    companyId = id;
}

export function companyStorageKey(key: string): string {
    return companyId ? `${key}:company:${companyId}` : key;
}

export function isCurrentCompanyStorageKey(key: string): boolean {
    return companyId ? key.endsWith(`:company:${companyId}`) : !key.includes(':company:');
}
