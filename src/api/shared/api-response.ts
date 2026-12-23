// ============================================================
// Nexus Command — Standardized API Response Wrapper
// Ref: README.md — Error handling conventions
// ============================================================

export interface ApiResponse<T> {
    success: boolean;
    data?: T;
    error?: {
        code: string;
        message: string;
        field?: string;
    };
    meta?: {
        total?: number;
        timestamp: string;
    };
}

export function successResponse<T>(data: T, total?: number): ApiResponse<T> {
    return {
        success: true,
        data,
        meta: {
            total,
            timestamp: new Date().toISOString(),
        },
    };
}

export function errorResponse(code: string, message: string, field?: string): ApiResponse<never> {
    return {
        success: false,
        error: { code, message, field },
        meta: {
            timestamp: new Date().toISOString(),
        },
    };
}
