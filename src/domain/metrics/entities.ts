// ============================================================
// Module 02 — Program Health Metrics: Domain Entities
// Ref: module-02-program-health-metrics.md, section 3
// ============================================================

import { ID, AuditInfo } from '../shared/types';

/** Metric Source — Origin of a metric
 * Ref: module-02, section 3.1 */
export const METRIC_SOURCE_TYPES = ['manual', 'api'] as const;
export type MetricSourceType = typeof METRIC_SOURCE_TYPES[number];

export interface MetricSource {
    id: ID;
    name: string;
    type: MetricSourceType;
    description: string;
    connected_system: string;
    active: boolean;
    audit: AuditInfo;
}

/** Metric Definition — What is being measured
 * Ref: module-02, section 3.2 */
export const METRIC_CATEGORIES = ['delivery', 'quality', 'flow', 'stability'] as const;
export type MetricCategory = typeof METRIC_CATEGORIES[number];

export const METRIC_UNITS = ['count', 'percentage', 'duration'] as const;
export type MetricUnit = typeof METRIC_UNITS[number];

export const AGGREGATION_METHODS = ['sum', 'average', 'latest'] as const;
export type AggregationMethod = typeof AGGREGATION_METHODS[number];

export const METRIC_DIRECTIONS = ['higher_is_better', 'lower_is_better'] as const;
export type MetricDirection = typeof METRIC_DIRECTIONS[number];

export interface MetricDefinition {
    id: ID;
    name: string;
    category: MetricCategory;
    unit: MetricUnit;
    aggregation_method: AggregationMethod;
    direction?: MetricDirection;
    description: string;
    audit: AuditInfo;
}

/** Metric Record — A single measurement
 * Ref: module-02, section 3.3
 * "Ingested data must be immutable after creation" */
export interface MetricRecord {
    id: ID;
    metric_definition_id: ID;
    program_id: ID;
    team_id: ID | null; // optional
    value: number;
    timestamp: string; // ISO 8601 — timezone-aware
    source_id: ID;
    audit: AuditInfo;
}

/** Health Rule — How metric values are interpreted
 * Ref: module-02, section 3.4 */
export const THRESHOLD_TYPES = ['min', 'max', 'range'] as const;
export type ThresholdType = typeof THRESHOLD_TYPES[number];

export const SEVERITIES = ['info', 'warning', 'critical'] as const;
export type Severity = typeof SEVERITIES[number];

export interface HealthRule {
    id: ID;
    metric_definition_id: ID;
    threshold_type: ThresholdType;
    threshold_value: number;
    threshold_value_max?: number; // for 'range' type
    severity: Severity;
    description: string;
    audit: AuditInfo;
}

/** Health evaluation result
 * Ref: module-02, section 4.3 */
export type HealthStatus = 'healthy' | 'warning' | 'critical';

export interface HealthEvaluation {
    metric_definition_id: ID;
    metric_name: string;
    current_value: number;
    status: HealthStatus;
    explanation: string;
    violated_rules: { rule_id: ID; severity: Severity; description: string }[];
}

/** Trend detection result
 * Ref: module-02, section 5 */
export type TrendDirection = 'improving' | 'stable' | 'degrading';

export interface TrendResult {
    metric_definition_id: ID;
    metric_name: string;
    trend: TrendDirection;
    current_value: number;
    previous_value: number;
    explanation: string;
}

/** Alert generated on rule violation
 * Ref: module-02, section 7 */
export interface HealthAlert {
    id: ID;
    metric_name: string;
    current_value: number;
    threshold_violated: string;
    severity: Severity;
    program_id: ID;
    team_id: ID | null;
    timestamp: string;
}
