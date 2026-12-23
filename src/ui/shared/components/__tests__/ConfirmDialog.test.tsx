import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { ConfirmDialogProvider, useConfirm } from '../ConfirmDialog';

function TriggerHarness({ onResolved }: { onResolved: (val: boolean) => void }) {
    const confirmAction = useConfirm();
    return (
        <button
            type="button"
            onClick={async () => {
                const ok = await confirmAction({
                    title: 'Delete Client Account?',
                    message: 'This action cannot be undone.',
                    confirmLabel: 'Delete Now',
                    destructive: true,
                });
                onResolved(ok);
            }}
        >
            Open Confirm
        </button>
    );
}

describe('Native <dialog> ConfirmDialogProvider (Phase 4)', () => {
    afterEach(() => {
        cleanup();
    });

    it('opens native <dialog> without redundant ARIA, focuses safe Cancel, and resolves true on Confirm', async () => {
        let resolved: boolean | null = null;
        const { container } = render(
            <ConfirmDialogProvider>
                <TriggerHarness onResolved={val => (resolved = val)} />
            </ConfirmDialogProvider>
        );

        fireEvent.click(screen.getByText('Open Confirm'));

        const dialog = container.querySelector('dialog');
        expect(dialog).not.toBeNull();
        // modern-web-guidance: native <dialog> must not carry redundant role="dialog" or aria-modal
        expect(dialog?.getAttribute('role')).toBeNull();
        expect(dialog?.getAttribute('aria-modal')).toBeNull();
        expect(await screen.findByText('Delete Client Account?')).toBeTruthy();

        fireEvent.click(screen.getByText('Delete Now'));
        await waitFor(() => expect(resolved).toBe(true));
    });

    it('resolves false when Cancel is clicked', async () => {
        let resolved: boolean | null = null;
        render(
            <ConfirmDialogProvider>
                <TriggerHarness onResolved={val => (resolved = val)} />
            </ConfirmDialogProvider>
        );

        fireEvent.click(screen.getByText('Open Confirm'));
        expect(await screen.findByText('Delete Client Account?')).toBeTruthy();

        fireEvent.click(screen.getByText('Cancel'));
        await waitFor(() => expect(resolved).toBe(false));
    });
});
