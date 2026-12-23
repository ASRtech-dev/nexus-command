// ============================================================
// Module 08 — Executive Reporting Services (API Layer)
// ============================================================

import { Store } from '../shared/store';
import { ID, generateId, createAuditInfo } from '../../domain/shared/types';
import { validateRequired, validateEnum } from '../../domain/shared/validation';
import { NotFoundError } from '../../domain/shared/errors';
import {
    ReportTemplate, GeneratedReport, ReportSection,
    REPORT_TYPES, REPORT_FORMATS, ReportType, ReportFormat,
} from '../../domain/reports/entities';
import { renderTemplate } from '../../domain/communication/entities';

const templateStore = new Store<ReportTemplate>('report-templates');
const reportStore = new Store<GeneratedReport>('generated-reports');

export const ReportTemplateService = {
    getAll: () => templateStore.getAll(),
    getByProgram: (pId: ID) => templateStore.filter(t => t.program_id === pId),
    getById(id: ID) { const t = templateStore.getById(id); if (!t) throw new NotFoundError('ReportTemplate', id); return t; },

    create(data: { name: string; type: string; sections: ReportSection[]; program_id: ID }, actor: string) {
        validateRequired(data.name, 'name');
        validateEnum(data.type, REPORT_TYPES, 'type');
        return templateStore.create({
            id: generateId(), name: data.name.trim(), type: data.type as ReportType,
            sections: data.sections || [], program_id: data.program_id, audit: createAuditInfo(actor),
        });
    },

    delete: (id: ID) => templateStore.delete(id),
};

export const GeneratedReportService = {
    getAll: () => reportStore.getAll(),
    getByProgram: (pId: ID) => reportStore.filter(r => r.program_id === pId),

    /** Generate a report from template + data variables */
    generate(data: { template_id: ID; variables: Record<string, string>; format: string; program_id: ID }, actor: string) {
        const template = ReportTemplateService.getById(data.template_id);
        validateEnum(data.format, REPORT_FORMATS, 'format');

        // Build content from sections
        const sortedSections = [...template.sections].sort((a, b) => a.order - b.order);
        let content = `# ${template.name}\n\n`;
        content += `*Generated: ${new Date().toLocaleDateString()} by ${actor}*\n\n---\n\n`;

        for (const section of sortedSections) {
            content += `## ${section.title}\n\n`;
            content += renderTemplate(section.content_template, data.variables);
            content += '\n\n';
        }

        return reportStore.create({
            id: generateId(), template_id: data.template_id,
            title: template.name, content,
            format: data.format as ReportFormat, program_id: data.program_id,
            generated_at: new Date().toISOString(), generated_by: actor,
        });
    },

    /** Create a report directly from a markdown string (useful for AI/Bot) */
    createAdHoc(data: { title: string; content: string; program_id: ID }, actor: string) {
        return reportStore.create({
            id: generateId(), template_id: ('adhoc-ai-' + generateId()) as unknown as ID,
            title: data.title, content: data.content,
            format: 'markdown', program_id: data.program_id,
            generated_at: new Date().toISOString(), generated_by: actor,
        });
    }
};
