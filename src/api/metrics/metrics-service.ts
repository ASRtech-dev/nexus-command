// ============================================================
// Module 02 — API: Metrics Services
// Ref: module-02-program-health-metrics.md, sections 4, 7, 8
// ============================================================

import { Store } from '../shared/store';
import { ID, generateId, createAuditInfo, updateAuditInfo } from '../../domain/shared/types';
import { validateRequired, validateEnum } from '../../domain/shared/validation';
import { NotFoundError, ValidationError } from '../../domain/shared/errors';
import {
    MetricSource, MetricDefinition, MetricRecord, HealthRule,
    METRIC_SOURCE_TYPES, METRIC_CATEGORIES, METRIC_UNITS, AGGREGATION_METHODS,
    METRIC_DIRECTIONS, THRESHOLD_TYPES, SEVERITIES, HealthAlert,
    MetricSourceType, MetricCategory, MetricUnit, AggregationMethod,
    MetricDirection, ThresholdType, Severity,
} from '../../domain/metrics/entities';
import { evaluateHealth, aggregateRecords, detectTrend, generateAlerts } from '../../domain/metrics/health-engine';

// === Stores ===
const sourceStore = new Store<MetricSource>('metric-sources');
const definitionStore = new Store<MetricDefinition>('metric-definitions');
const recordStore = new Store<MetricRecord>('metric-records');
const ruleStore = new Store<HealthRule>('health-rules');
const alertStore = new Store<HealthAlert>('health-alerts');

export const MetricSourceService = {
    getAll: () => sourceStore.getAll(),
    getById(id: ID) {
        const s = sourceStore.getById(id);
        if (!s) throw new NotFoundError('MetricSource', id);
        return s;
    },
    create(data: { name: string; type: string; description: string; connected_system: string }, actor: string) {
        validateRequired(data.name, 'name');
        validateEnum(data.type, METRIC_SOURCE_TYPES, 'type');
        return sourceStore.create({
            id: generateId(), name: data.name.trim(), type: data.type as MetricSourceType,
            description: data.description?.trim() || '', connected_system: data.connected_system?.trim() || '',
            active: true, audit: createAuditInfo(actor),
        });
    },
    update(id: ID, data: Partial<{ name: string; description: string; connected_system: string; active: boolean }>, actor: string) {
        this.getById(id);
        return sourceStore.update(id, prev => ({
            ...prev, name: data.name?.trim() || prev.name,
            description: data.description?.trim() ?? prev.description,
            connected_system: data.connected_system?.trim() ?? prev.connected_system,
            active: data.active ?? prev.active,
            audit: updateAuditInfo(prev.audit, actor),
        }));
    },
    delete: (id: ID) => sourceStore.delete(id),
};

export const MetricDefinitionService = {
    getAll: () => definitionStore.getAll(),
    getById(id: ID) {
        const d = definitionStore.getById(id);
        if (!d) throw new NotFoundError('MetricDefinition', id);
        return d;
    },
    create(
        data: {
            name: string;
            category: string;
            unit: string;
            aggregation_method: string;
            direction?: string;
            description: string;
        },
        actor: string
    ) {
        validateRequired(data.name, 'name');
        validateEnum(data.category, METRIC_CATEGORIES, 'category');
        validateEnum(data.unit, METRIC_UNITS, 'unit');
        validateEnum(data.aggregation_method, AGGREGATION_METHODS, 'aggregation_method');
        if (data.direction) {
            validateEnum(data.direction, METRIC_DIRECTIONS, 'direction');
        }
        return definitionStore.create({
            id: generateId(), name: data.name.trim(), category: data.category as MetricCategory,
            unit: data.unit as MetricUnit, aggregation_method: data.aggregation_method as AggregationMethod,
            direction: data.direction as MetricDirection | undefined,
            description: data.description?.trim() || '', audit: createAuditInfo(actor),
        });
    },
    delete: (id: ID) => definitionStore.delete(id),
};

export const MetricRecordService = {
    getAll: () => recordStore.getAll(),
    getByProgram: (programId: ID) => recordStore.filter(r => r.program_id === programId),
    getByDefinition: (defId: ID) => recordStore.filter(r => r.metric_definition_id === defId),
    getByProgramAndDefinition: (programId: ID, defId: ID) =>
        recordStore.filter(r => r.program_id === programId && r.metric_definition_id === defId),

    /** Create — immutable after creation per spec */
    create(data: { metric_definition_id: ID; program_id: ID; team_id: ID | null; value: number; source_id: ID }, actor: string) {
        validateRequired(data.metric_definition_id, 'metric_definition_id');
        validateRequired(data.program_id, 'program_id');
        if (typeof data.value !== 'number' || !Number.isFinite(data.value)) {
            throw new ValidationError('Metric record value must be a finite number.');
        }
        const created = recordStore.create({
            id: generateId(), metric_definition_id: data.metric_definition_id,
            program_id: data.program_id, team_id: data.team_id,
            value: data.value, timestamp: new Date().toISOString(),
            source_id: data.source_id, audit: createAuditInfo(actor),
        });
        HealthEvaluationService.syncAlertsForProgram(data.program_id);
        return created;
    },
};

export const HealthRuleService = {
    getAll: () => ruleStore.getAll(),
    getByDefinition: (defId: ID) => ruleStore.filter(r => r.metric_definition_id === defId),

    create(data: { metric_definition_id: ID; threshold_type: string; threshold_value: number; threshold_value_max?: number; severity: string; description: string }, actor: string) {
        validateRequired(data.metric_definition_id, 'metric_definition_id');
        validateEnum(data.threshold_type, THRESHOLD_TYPES, 'threshold_type');
        validateEnum(data.severity, SEVERITIES, 'severity');
        if (!Number.isFinite(data.threshold_value)) {
            throw new ValidationError('threshold_value must be a finite number.');
        }
        if (data.threshold_value_max !== undefined && !Number.isFinite(data.threshold_value_max)) {
            throw new ValidationError('threshold_value_max must be a finite number.');
        }
        if (
            data.threshold_type === 'range' &&
            data.threshold_value_max !== undefined &&
            data.threshold_value_max < data.threshold_value
        ) {
            throw new ValidationError('threshold_value_max must be greater than or equal to threshold_value.');
        }
        const created = ruleStore.create({
            id: generateId(), metric_definition_id: data.metric_definition_id,
            threshold_type: data.threshold_type as ThresholdType,
            threshold_value: data.threshold_value,
            threshold_value_max: data.threshold_value_max,
            severity: data.severity as Severity,
            description: data.description?.trim() || '', audit: createAuditInfo(actor),
        });
        // Re-sync alerts for all programs that have records for this metric definition
        const affectedProgramIds = new Set(
            recordStore.filter(r => r.metric_definition_id === data.metric_definition_id).map(r => r.program_id)
        );
        for (const pId of affectedProgramIds) {
            HealthEvaluationService.syncAlertsForProgram(pId);
        }
        return created;
    },
    delete: (id: ID) => ruleStore.delete(id),
};

export const HealthAlertService = {
    getAll: () => alertStore.getAll(),
    getByProgram: (programId: ID) => alertStore.filter(a => a.program_id === programId),
};

const MAX_ALERTS_PER_PROGRAM = 100;

/** Combined service for health evaluation */
export const HealthEvaluationService = {
    /** Evaluate a program's health across all metrics (strictly read-only — zero storage side effects) */
    evaluateProgram(programId: ID) {
        const definitions = definitionStore.getAll();
        const rules = ruleStore.getAll();
        const allRecords = recordStore.filter(r => r.program_id === programId);
        const results = [];

        for (const def of definitions) {
            const records = allRecords.filter(r => r.metric_definition_id === def.id);
            if (records.length === 0) continue;

            const currentValue = aggregateRecords(records, def.aggregation_method);
            const evaluation = evaluateHealth(def, currentValue, rules);
            results.push(evaluation);
        }

        return results;
    },

    /** Persist deduplicated alerts for a program (called on write mutations, never during UI renders) */
    syncAlertsForProgram(programId: ID) {
        const evaluations = this.evaluateProgram(programId);
        const existing = alertStore.filter(a => a.program_id === programId);
        const existingKeys = new Set(
            existing.map(a => `${a.metric_name}|${a.threshold_violated}|${a.severity}`)
        );

        let count = existing.length;
        for (const evaluation of evaluations) {
            const candidateAlerts = generateAlerts(evaluation, programId, null);
            for (const alert of candidateAlerts) {
                const key = `${alert.metric_name}|${alert.threshold_violated}|${alert.severity}`;
                if (existingKeys.has(key)) continue;
                if (count >= MAX_ALERTS_PER_PROGRAM) return;
                alertStore.create(alert);
                existingKeys.add(key);
                count += 1;
            }
        }
    },

    /** Detect trends for a program */
    detectProgramTrends(programId: ID) {
        const definitions = definitionStore.getAll();
        const allRecords = recordStore.filter(r => r.program_id === programId);
        const trends = [];

        for (const def of definitions) {
            const records = allRecords
                .filter(r => r.metric_definition_id === def.id)
                .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

            if (records.length < 2) continue;

            // Split into equal-sized current and previous windows so sum/avg trends are unbiased on odd lengths
            const mid = Math.floor(records.length / 2);
            const currentRecords = records.slice(0, mid);
            const previousRecords = records.slice(mid, mid * 2);

            const currentValue = aggregateRecords(currentRecords, def.aggregation_method);
            const previousValue = aggregateRecords(previousRecords, def.aggregation_method);

            trends.push(detectTrend(def, currentValue, previousValue));
        }

        return trends;
    },
};
