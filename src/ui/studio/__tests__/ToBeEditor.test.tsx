import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { crmApi, GraphSaveError } from '../../../api/http-client';
import { ConfirmDialogProvider } from '../../shared/components/ConfirmDialog';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToBeEditor, type EditableToBeProcess } from '../ToBeEditor';
import { ToBeWorkbench } from '../ToBeWorkbench';

const toBe: EditableToBeProcess = {
    id: 'tb-1',
    name: 'Order intake (To-Be Optimized)',
    status: 'to_be_designed',
    graph_revision: 1,
    graph_nodes: [
        { id: 'a', name: 'Intake', role_lane: 'Sales', duration_min: 5, wait_min: 10 },
        { id: 'b', name: 'Copy to Excel', role_lane: 'Admin', duration_min: 20, wait_min: 30 },
        { id: 'c', name: 'Ship', role_lane: 'Logistics', duration_min: 5, wait_min: 0 },
    ],
    graph_edges: [
        { source: 'a', target: 'b' },
        { source: 'b', target: 'c' },
    ],
};

function renderEditor(props: Partial<React.ComponentProps<typeof ToBeEditor>> = {}) {
    return render(
        <ConfirmDialogProvider>
            <ToBeEditor process={toBe} {...props} />
        </ConfirmDialogProvider>
    );
}

async function confirmDialog() {
    await waitFor(() => expect(document.querySelector('dialog button[value="confirm"]')).not.toBeNull());
    fireEvent.click(document.querySelector('dialog button[value="confirm"]') as HTMLButtonElement);
}

describe('ToBeEditor (HITL To-Be revisions)', () => {
    beforeEach(() => {
        sessionStorage.clear();
        vi.spyOn(crmApi, 'listGraphRevisions').mockResolvedValue([]);
    });
    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
    });

    it('marks the draft dirty and saves a revision only with a change note and confirmation', async () => {
        const save = vi.spyOn(crmApi, 'updateProcessGraph').mockResolvedValue({
            ...toBe,
            graph_revision: 2,
        } as unknown as Awaited<ReturnType<typeof crmApi.updateProcessGraph>>);
        const onSaved = vi.fn();
        const onDraftChange = vi.fn();
        renderEditor({ onSaved, onDraftChange });

        expect(screen.queryByTestId('tobe-dirty')).toBeNull();
        fireEvent.change(screen.getByLabelText('Step name 1'), { target: { value: 'Webhook intake' } });
        expect(screen.getByTestId('tobe-dirty')).toBeTruthy();
        expect(onDraftChange).toHaveBeenLastCalledWith(expect.objectContaining({ nodes: expect.any(Array) }));

        const saveBtn = screen.getByRole('button', { name: 'Save revision' }) as HTMLButtonElement;
        // No typing needed: the note defaults to the automatic change summary.
        expect(saveBtn.disabled).toBe(false);
        expect(screen.getByTestId('tobe-pending-changes').textContent).toContain('«Intake» → «Webhook intake»: name');
        fireEvent.change(screen.getByLabelText(/Change note/), {
            target: { value: 'Intake via webhook' },
        });
        fireEvent.click(saveBtn);
        await confirmDialog();

        await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
        const [pid, body] = save.mock.calls[0];
        expect(pid).toBe('tb-1');
        expect(body.expected_revision).toBe(1);
        expect(body.change_note).toBe('Intake via webhook');
        expect(body.nodes[0].name).toBe('Webhook intake');
        expect(body.edges).toEqual([
            { source: 'a', target: 'b' },
            { source: 'b', target: 'c' },
        ]);
        await waitFor(() => expect(onSaved).toHaveBeenCalled());
    });

    it('offers a reload when the server reports a stale revision (409)', async () => {
        vi.spyOn(crmApi, 'updateProcessGraph').mockRejectedValue(
            new GraphSaveError(409, 'Stale revision: expected 1, current 2', [])
        );
        const onReload = vi.fn();
        renderEditor({ onReload });
        fireEvent.change(screen.getByLabelText('Wait time 2'), { target: { value: '5' } });
        fireEvent.change(screen.getByLabelText(/Change note/), { target: { value: 'Less wait' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save revision' }));
        await confirmDialog();
        const reload = await screen.findByRole('button', { name: 'Reload latest' });
        fireEvent.click(reload);
        expect(onReload).toHaveBeenCalled();
    });

    it('deletes a step after confirmation and splices the flow', async () => {
        const save = vi.spyOn(crmApi, 'updateProcessGraph').mockResolvedValue({
            ...toBe,
            graph_revision: 2,
        } as unknown as Awaited<ReturnType<typeof crmApi.updateProcessGraph>>);
        renderEditor();
        fireEvent.click(screen.getByRole('button', { name: 'Delete step 2' }));
        await confirmDialog();
        await waitFor(() => expect(screen.queryByTestId('tobe-row-b')).toBeNull());
        fireEvent.change(screen.getByLabelText(/Change note/), { target: { value: 'Remove NVA copy' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save revision' }));
        await confirmDialog();
        await waitFor(() => expect(save).toHaveBeenCalled());
        expect(save.mock.calls[0][1].edges).toEqual([{ source: 'a', target: 'c', edge_type: 'async_event' }]);
    });

    it('workbench keeps the original As-Is visible in every view mode', () => {
        const asIs = { ...toBe, id: 'asis-1', name: 'Order intake (As-Is)', status: 'as_is' };
        render(
            <QueryClientProvider client={new QueryClient()}>
                <ToBeWorkbench process={{ ...toBe, source_process_id: 'asis-1' }} allProcesses={[asIs, toBe]} />
            </QueryClientProvider>
        );
        expect(screen.getByText(/original As-Is: Order intake \(As-Is\)/)).toBeTruthy();
        expect(screen.getByText(/AS-IS Baseline/)).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Editor only' }));
        expect(screen.getByLabelText('Original As-Is (read-only)').textContent).toContain('Intake → Copy to Excel → Ship');
        fireEvent.click(screen.getByRole('button', { name: 'Diff' }));
        expect(screen.getByText(/AS-IS Baseline/)).toBeTruthy();
    });

    it('warns when an AI-agent step has no human-in-the-loop after it and blocks invalid graphs', () => {
        renderEditor();
        fireEvent.change(screen.getByLabelText('Lean action 1'), { target: { value: 'AUTOMATE_AI_AGENT' } });
        expect(screen.getByRole('status').textContent).toContain('no Human-in-the-loop checkpoint');
        fireEvent.change(screen.getByLabelText('Lean action 2'), { target: { value: 'HUMAN_IN_THE_LOOP' } });
        expect(screen.queryByText(/no Human-in-the-loop checkpoint/)).toBeNull();

        fireEvent.change(screen.getByLabelText('Step name 3'), { target: { value: '' } });
        fireEvent.change(screen.getByLabelText(/Change note/), { target: { value: 'note' } });
        expect(screen.getByText('Step name is required.')).toBeTruthy();
        expect((screen.getByRole('button', { name: 'Save revision' }) as HTMLButtonElement).disabled).toBe(true);
    });
    it('keeps an unsaved draft and its undo history when the editor is reopened', () => {
        renderEditor();
        fireEvent.change(screen.getByLabelText('Wait time 2'), { target: { value: '5' } });
        cleanup();
        renderEditor();
        expect(screen.getByTestId('tobe-dirty')).toBeTruthy();
        expect((screen.getByLabelText('Wait time 2') as HTMLInputElement).value).toBe('5');
        fireEvent.click(screen.getByRole('button', { name: /Undo/ }));
        expect(screen.queryByTestId('tobe-dirty')).toBeNull();
    });
    it('ignores a stored draft made on an older revision', () => {
        renderEditor();
        fireEvent.change(screen.getByLabelText('Wait time 2'), { target: { value: '5' } });
        cleanup();
        render(
            <ConfirmDialogProvider>
                <ToBeEditor process={{ ...toBe, graph_revision: 2 }} />
            </ConfirmDialogProvider>
        );
        expect(screen.queryByTestId('tobe-dirty')).toBeNull();
    });
    it('undoes and redoes edits and saves the automatic note when none is typed', async () => {
        const save = vi.spyOn(crmApi, 'updateProcessGraph').mockResolvedValue({
            ...toBe,
            graph_revision: 2,
        } as unknown as Awaited<ReturnType<typeof crmApi.updateProcessGraph>>);
        renderEditor();
        fireEvent.change(screen.getByLabelText('Wait time 2'), { target: { value: '5' } });
        expect(screen.getByTestId('tobe-dirty')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: /Undo/ }));
        expect(screen.queryByTestId('tobe-dirty')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /Redo/ }));
        expect(screen.getByTestId('tobe-dirty')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Save revision' }));
        await confirmDialog();
        await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
        expect(save.mock.calls[0][1].change_note).toBe('«Copy to Excel»: wait');
    });

    it('rebuilds older versions from the revision log and loads one into the draft', async () => {
        vi.spyOn(crmApi, 'listGraphRevisions').mockResolvedValue([
            {
                revision: 2,
                actor: 'Ana',
                created_at: '2026-12-09T10:00:00Z',
                change_note: 'Removed copy step',
                previous_graph: {
                    nodes: [...toBe.graph_nodes!, { id: 'd', name: 'Legacy fax', role_lane: 'Admin', duration_min: 3, wait_min: 0 }],
                    edges: [...toBe.graph_edges!, { source: 'c', target: 'd' }],
                },
            },
        ] as unknown as Awaited<ReturnType<typeof crmApi.listGraphRevisions>>);
        renderEditor({ process: { ...toBe, graph_revision: 2 } });
        const list = await screen.findByTestId('tobe-versions');
        expect(list.textContent).toContain('r2');
        expect(list.textContent).toContain('Initial version');
        fireEvent.click(screen.getByRole('button', { name: /Show changes/ }));
        expect(list.textContent).toContain('Removed step «Legacy fax»');
        fireEvent.click(screen.getByRole('button', { name: 'Go back to r1' }));
        await confirmDialog();
        await waitFor(() => expect(screen.getByTestId('tobe-dirty')).toBeTruthy());
        expect(screen.getByTestId('tobe-row-d')).toBeTruthy();
        expect((screen.getByLabelText(/Change note/) as HTMLInputElement).value).toBe('Restore of version r1');
    });
});
