// ============================================================
// Module 02 — Health Evaluation Engine
// Ref: module-02-program-health-metrics.md, sections 4.3 and 5
// "All evaluations must be rule-based and explainable"
// "No regression, prediction, or probabilistic logic is allowed"
// ============================================================

import { ID } from '../shared/types';
import {
    MetricDefinition,
    MetricRecord,
    HealthRule,
    HealthEvaluation,
    HealthStatus,
    TrendResult,
    TrendDirection,
    HealthAlert,
} from './entities';
import { generateId } from '../shared/types';

const LOWER_IS_BETTER_NAME_RE =
    /error|defect|bug|incident|fail|latency|rework|burn|churn|drop|downtime|delay|wait|cost|retraso|fallo/i;

export function isLowerBetterMetric(definition: MetricDefinition): boolean {
    if (definition.direction === 'lower_is_better') return true;
    if (definition.direction === 'higher_is_better') return false;
    return definition.unit === 'duration' || LOWER_IS_BETTER_NAME_RE.test(definition.name);
}

/**
 * Evaluate a metric's health against its defined rules.
 * Deterministic: same inputs always produce same result.
 *
 * Ref: module-02, section 4.3
 */
export function evaluateHealth(
    definition: MetricDefinition,
    currentValue: number,
    rules: HealthRule[]
): HealthEvaluation {
    if (!Number.isFinite(currentValue)) {
        return {
            metric_definition_id: definition.id,
            metric_name: definition.name,
            current_value: 0,
            status: 'critical',
            explanation: `${definition.name} received a non-finite measurement value and cannot be trusted.`,
            violated_rules: [],
        };
    }

    const violatedRules: HealthEvaluation['violated_rules'] = [];

    for (const rule of rules) {
        if (rule.metric_definition_id !== definition.id) continue;

        let violated = false;
        switch (rule.threshold_type) {
            case 'min':
                violated = currentValue < rule.threshold_value;
                break;
            case 'max':
                violated = currentValue > rule.threshold_value;
                break;
            case 'range':
                violated = currentValue < rule.threshold_value ||
                    (rule.threshold_value_max !== undefined && currentValue > rule.threshold_value_max);
                break;
        }

        if (violated) {
            violatedRules.push({
                rule_id: rule.id,
                severity: rule.severity,
                description: rule.description,
            });
        }
    }

    // Determine overall status: worst severity wins
    let status: HealthStatus = 'healthy';
    if (violatedRules.some(r => r.severity === 'critical')) {
        status = 'critical';
    } else if (violatedRules.some(r => r.severity === 'warning')) {
        status = 'warning';
    }

    // Build explanation
    let explanation: string;
    if (violatedRules.length === 0) {
        explanation = `${definition.name} is within acceptable thresholds (current: ${currentValue} ${definition.unit}).`;
    } else {
        const ruleDescriptions = violatedRules.map(r => `[${r.severity.toUpperCase()}] ${r.description}`);
        explanation = `${definition.name} has ${violatedRules.length} rule violation(s) (current: ${currentValue} ${definition.unit}): ${ruleDescriptions.join('; ')}`;
    }

    return {
        metric_definition_id: definition.id,
        metric_name: definition.name,
        current_value: currentValue,
        status,
        explanation,
        violated_rules: violatedRules,
    };
}

/**
 * Aggregate metric records using the definition's aggregation method.
 * Deterministic and reproducible.
 *
 * Ref: module-02, section 4.2
 */
export function aggregateRecords(
    records: MetricRecord[],
    method: MetricDefinition['aggregation_method']
): number {
    const valid = records.filter(r => Number.isFinite(r.value));
    if (valid.length === 0) return 0;

    switch (method) {
        case 'sum':
            return valid.reduce((acc, r) => acc + r.value, 0);
        case 'average':
            return valid.reduce((acc, r) => acc + r.value, 0) / valid.length;
        case 'latest':
            return [...valid].sort((a, b) =>
                Date.parse(b.timestamp) - Date.parse(a.timestamp)
            )[0].value;
    }
}

/**
 * Detect trend using explicit comparisons.
 * Current period vs previous period.
 *
 * Ref: module-02, section 5
 * "Trend detection must be implemented using explicit comparisons"
 */
export function detectTrend(
    definition: MetricDefinition,
    currentValue: number,
    previousValue: number,
    tolerance = 0.05 // 5% tolerance to determine "stable"
): TrendResult {
    if (!Number.isFinite(currentValue) || !Number.isFinite(previousValue)) {
        return {
            metric_definition_id: definition.id,
            metric_name: definition.name,
            trend: 'stable',
            current_value: Number.isFinite(currentValue) ? currentValue : 0,
            previous_value: Number.isFinite(previousValue) ? previousValue : 0,
            explanation: `${definition.name} trend unavailable due to non-finite measurement.`,
        };
    }

    let trend: TrendDirection;
    const delta = currentValue - previousValue;
    const pctChange = previousValue !== 0 ? Math.abs(delta / previousValue) : (delta !== 0 ? 1 : 0);
    const lowerIsBetter = isLowerBetterMetric(definition);

    if (pctChange <= tolerance) {
        trend = 'stable';
    } else if (delta > 0) {
        trend = lowerIsBetter ? 'degrading' : 'improving';
    } else {
        trend = lowerIsBetter ? 'improving' : 'degrading';
    }

    const explanation =
        trend === 'stable'
            ? `${definition.name} is stable at ${currentValue} ${definition.unit} (previous: ${previousValue}).`
            : trend === 'improving'
                ? `${definition.name} is improving: ${previousValue} → ${currentValue} ${definition.unit} (${delta > 0 ? '+' : ''}${delta.toFixed(1)}).`
                : `${definition.name} is degrading: ${previousValue} → ${currentValue} ${definition.unit} (${delta > 0 ? '+' : ''}${delta.toFixed(1)}).`;

    return {
        metric_definition_id: definition.id,
        metric_name: definition.name,
        trend,
        current_value: currentValue,
        previous_value: previousValue,
        explanation,
    };
}

/**
 * Generate alerts from health evaluations.
 *
 * Ref: module-02, section 7
 * "Alerts are informational only (no auto-actions)"
 */
export function generateAlerts(
    evaluation: HealthEvaluation,
    programId: ID,
    teamId: ID | null
): HealthAlert[] {
    return evaluation.violated_rules.map(rule => ({
        id: generateId(),
        metric_name: evaluation.metric_name,
        current_value: evaluation.current_value,
        threshold_violated: rule.description,
        severity: rule.severity,
        program_id: programId,
        team_id: teamId,
        timestamp: new Date().toISOString(),
    }));
}
