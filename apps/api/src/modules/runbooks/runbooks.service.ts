import { BadRequestException, Injectable } from '@nestjs/common';
import { DocumentsService } from '@/modules/documents/documents.service';
import { ReviewsService } from '@/modules/agent-jobs/services/reviews.service';
import { renderRunbook, runbookDocumentSchema, runbookTemplateProblem, type RunbookDocument } from './runbook.logic';

const KIND = 'runbook';

export interface RunbookView extends RunbookDocument {
    version: number;
    updatedAt: string;
    updatedBy: string | null;
}

/**
 * Stored runbooks: a versioned document (kind `runbook`) plus execution. A run renders the template, refuses missing
 * variables and an unconfirmed request, then starts one ordinary job through `ReviewsService` so policy and routing
 * apply exactly as they do for a review or an investigation.
 */
@Injectable()
export class RunbooksService {
    constructor(
        private readonly documents: DocumentsService,
        private readonly reviews: ReviewsService,
    ) {}

    private view(row: { key?: string; data: Record<string, unknown>; version: number; updatedAt: string; createdBy: string | null }): RunbookView {
        const parsed = runbookDocumentSchema.safeParse(row.data);
        if (!parsed.success) throw new BadRequestException(`Runbook “${row.key ?? 'unknown'}” is invalid: ${parsed.error.issues[0]?.message ?? 'unknown problem'}`);
        return { ...parsed.data, version: row.version, updatedAt: row.updatedAt, updatedBy: row.createdBy };
    }

    async list(scope?: string): Promise<{ runbooks: RunbookView[]; problems: string[] }> {
        const runbooks: RunbookView[] = [];
        const problems: string[] = [];
        for (const row of await this.documents.list(KIND, scope)) {
            try {
                runbooks.push(this.view(row));
            } catch (error) {
                problems.push(`${row.key}: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        return { runbooks, problems };
    }

    async get(key: string, scope: string): Promise<RunbookView> {
        return this.view(await this.documents.get(KIND, scope, key));
    }

    async save(input: RunbookDocument, actor: string): Promise<RunbookView> {
        const stored = runbookDocumentSchema.parse(input);
        const problem = runbookTemplateProblem(stored.instruction, stored.variables);
        if (problem) throw new BadRequestException(problem);
        const document = await this.documents.put(KIND, stored.scope, stored.key, { ...stored });
        return { ...stored, version: document.version, updatedAt: document.updatedAt, updatedBy: actor };
    }

    async remove(key: string, scope: string): Promise<number> {
        return await this.documents.remove(KIND, scope, key);
    }

    /** Confirmation is mandatory: a runbook is executable instructions, not a suggestion. */
    async run(input: { key: string; scope: string; variables: Record<string, string>; confirmed: boolean }, actor: string): Promise<{ jobId: string; created: boolean; rendered: string }> {
        if (!input.confirmed) throw new BadRequestException('Confirm the runbook before starting it');
        const runbook = await this.get(input.key, input.scope);
        const rendered = renderRunbook(runbook.instruction, runbook.variables, input.variables ?? {});
        if (rendered.missing.length) {
            const labels = rendered.missing.map((key) => runbook.variables.find((variable) => variable.key === key)?.label ?? key);
            throw new BadRequestException(`Missing: ${labels.join(', ')}`);
        }
        if (!rendered.text.trim()) throw new BadRequestException('The runbook rendered to nothing');

        const { job, created } = await this.reviews.request(
            {
                scope: runbook.scope,
                target: { type: 'task' },
                mode: runbook.mode,
                instruction: rendered.text,
            },
            actor,
        );
        return { jobId: job.id, created, rendered: rendered.text };
    }
}
