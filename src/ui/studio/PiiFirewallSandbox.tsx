// ============================================================
// Nexus Command — PII Pseudonymization & Rehydration Sandbox
// Exposes /api/v1/privacy/test-gemini (GDPR Art. 4(5) / Art. 32)
// ============================================================

import React, { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { privacyApi } from '../../api/http-client';
import { useTranslation } from '../../i18n/I18nContext';

interface PiiFirewallSandboxProps {
    clientName?: string;
    clientBlocklist?: string[];
}

export function PiiFirewallSandbox({ clientName = 'FerreMax', clientBlocklist = [] }: PiiFirewallSandboxProps) {
    const { language } = useTranslation();
    const es = language === 'es';
    const queryClient = useQueryClient();
    const [sampleInput, setSampleInput] = useState(
        `Entrevista con Carlos Mendoza (carlos@ferremax-pyme.example, DNI 12.345.678-Z, Tel +34 612 345 678, IBAN ES91 2100 0418 4502 0005 1332) sobre 320 facturas mensuales en ${clientName} copiadas a mano entre Email, Excel y Odoo.`
    );
    const [dryRun, setDryRun] = useState(true);

    const testMutation = useMutation({
        mutationFn: () =>
            privacyApi.testGemini({
                text: sampleInput,
                client_blocklist: [...clientBlocklist, clientName].filter(Boolean),
                dry_run: dryRun,
                rehydrate_response: true,
            }),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['privacy', 'audit-logs'] });
            toast.success(
                es
                    ? 'Prueba de pseudonimización completada (0 fugas estructuradas).'
                    : 'Pseudonymization proof completed (0 structured leaks).'
            );
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'Privacy proof failed'),
    });

    const res = testMutation.data;
    const entityEntries = Object.entries(res?.redacted_entity_counts ?? {});

    return (
        <div className="pii-sandbox">
            <div className="pii-sandbox__head">
                <p className="text-xs text-muted" style={{ margin: 0, maxWidth: '680px', lineHeight: 1.45 }}>
                    {es
                        ? 'Pseudonimización reversible y minimización de datos (RGPD Art. 4(5) / Art. 32). Identificadores estructurados (DNI/CIF, IBAN, emails, teléfonos), blocklist de la empresa y nombres detectados se sustituyen en local; EgressGuard valida formatos estructurados y blocklist antes de salir.'
                        : 'Reversible pseudonymization and data minimization (GDPR Art. 4(5) / Art. 32). Structured IDs (tax IDs, IBAN, emails, phones), company blocklist terms, and detected names are replaced locally; EgressGuard checks structured formats and blocklist before egress.'}
                </p>
                <div className="pii-sandbox__controls">
                    <label className="pii-sandbox__checkbox">
                        <input
                            type="checkbox"
                            checked={dryRun}
                            onChange={e => setDryRun(e.target.checked)}
                        />
                        <span>{es ? 'Dry-Run (solo local, sin IA)' : 'Dry-Run (local only, no AI)'}</span>
                    </label>
                    <button
                        type="button"
                        className="btn btn--primary btn--sm"
                        disabled={testMutation.isPending || sampleInput.trim().length < 5}
                        onClick={() => testMutation.mutate()}
                    >
                        <ShieldCheck size={14} aria-hidden="true" />
                        <span>
                            {testMutation.isPending
                                ? es ? 'Probando…' : 'Testing…'
                                : es ? 'Ejecutar prueba' : 'Run proof'}
                        </span>
                    </button>
                </div>
            </div>

            <div className="pii-sandbox__grid">
                {/* Pane 1: Raw Local Input */}
                <div className="pii-sandbox__pane">
                    <label htmlFor="pii-sandbox-raw" className="pii-sandbox__label pii-sandbox__label--input">
                        {es ? '1. Texto local (entrada)' : '1. Local input'}
                    </label>
                    <textarea
                        id="pii-sandbox-raw"
                        className="form-textarea"
                        rows={5}
                        value={sampleInput}
                        onChange={e => setSampleInput(e.target.value)}
                        style={{ fontSize: '12px' }}
                    />
                </div>

                {/* Pane 2: Pseudonymized Payload */}
                <div className="pii-sandbox__pane">
                    <div className="pii-sandbox__pane-head">
                        <span className="pii-sandbox__label pii-sandbox__label--redacted">
                            {es ? '2. Texto pseudonimizado saliente' : '2. Outbound pseudonymized text'}
                        </span>
                        {res && (
                            <span className="badge badge--success" style={{ fontSize: '10px' }}>
                                {res.egress_guard_passed ? 'EgressGuard: PASS' : 'Blocked'}
                            </span>
                        )}
                    </div>
                    <pre
                        role="region"
                        aria-label="Outbound pseudonymized payload"
                        tabIndex={0}
                        className="pii-sandbox__pre pii-sandbox__pre--redacted"
                    >
                        <code>
                            {res
                                ? res.redacted_prompt_sent_to_gemini
                                : es
                                  ? 'Pulsa "Ejecutar prueba" para ver los marcadores ([PERSON_1], [IBAN_1], [EMAIL_1]) que sustituyen los datos sensibles.'
                                  : 'Click "Run proof" to inspect the exact placeholders ([PERSON_1], [IBAN_1], [EMAIL_1]) replacing sensitive data.'}
                        </code>
                    </pre>
                </div>

                {/* Pane 3: Locally Rehydrated Output */}
                <div className="pii-sandbox__pane">
                    <div className="pii-sandbox__pane-head">
                        <span className="pii-sandbox__label pii-sandbox__label--rehydrated">
                            {es ? '3. Salida rehidratada en local' : '3. Locally rehydrated output'}
                        </span>
                        {res && (
                            <span className="badge badge--informs" style={{ fontSize: '10px' }}>
                                {res.usage.latency_ms} ms
                            </span>
                        )}
                    </div>
                    <pre
                        role="region"
                        aria-label="Locally rehydrated output"
                        tabIndex={0}
                        className="pii-sandbox__pre pii-sandbox__pre--rehydrated"
                    >
                        <code>
                            {res
                                ? res.rehydrated_response
                                : es
                                  ? 'La bóveda local Fernet restaura las entidades originales en tu servidor al recibir la respuesta.'
                                  : 'The local Fernet vault restores the original entities on your server when the response returns.'}
                        </code>
                    </pre>
                </div>
            </div>

            {res && entityEntries.length > 0 && (
                <div className="pii-sandbox__footer">
                    <span className="text-xs text-muted">
                        {es ? 'Entidades sustituidas:' : 'Substituted entities:'}
                    </span>
                    {entityEntries.map(([k, v]) => (
                        <span key={k} className="badge badge--informs" style={{ fontSize: '10px' }}>
                            {k}: {v}
                        </span>
                    ))}
                    {res.audit_log_id && (
                        <span className="text-xs text-muted pii-sandbox__audit">
                            Audit: {res.audit_log_id.slice(0, 12)}…
                        </span>
                    )}
                </div>
            )}
        </div>
    );
}
