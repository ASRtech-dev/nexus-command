/** React Flow needs ResizeObserver (absent in jsdom): callers fall back to the table there. */
export const canvasSupported =
    typeof window !== 'undefined' && typeof (window as { ResizeObserver?: unknown }).ResizeObserver !== 'undefined';
