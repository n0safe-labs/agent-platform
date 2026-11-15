import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { validateWorkflow, workflowSpecSchema, workflowsContract } from '@agent-platform/api-contracts';
import type { WorkflowIssue } from '@agent-platform/api-contracts';
import { DocumentsService } from '@/modules/documents/documents.service';
import { WORKFLOW_KIND } from './workflow-runner.types';

export interface WorkflowDocumentValidation {
    document: { scope: string; key: string; version: number };
    valid: boolean;
    errors: WorkflowIssue[];
    warnings: WorkflowIssue[];
}

/** Stored workflow JSON -> the validation report. A spec the schema rejects becomes one error per field. */
export function validateWorkflowDocument(
    address: { scope: string; key: string; version: number },
    data: unknown,
): WorkflowDocumentValidation {
    const parsed = workflowSpecSchema.safeParse(data);
    if (!parsed.success) {
        return {
            document: address,
            valid: false,
            errors: parsed.error.issues.map((issue) => ({
                code: 'invalid-spec',
                message: `${issue.path.join('.') || 'spec'}: ${issue.message}`,
                stepId: null,
                severity: 'error' as const,
            })),
            warnings: [],
        };
    }
    const report = validateWorkflow(parsed.data);
    return { document: address, valid: report.valid, errors: report.errors, warnings: report.warnings };
}

/** Validates a stored workflow document by address, so the Studio checks what the runner would actually load. */
@Controller()
export class WorkflowsController {
    constructor(private readonly documents: DocumentsService) {}

    @Implement(workflowsContract.validate)
    validate() {
        return implement(workflowsContract.validate).handler(async ({ input }) => {
            const document = await this.documents.get(WORKFLOW_KIND, input.scope, input.key, input.version);
            return validateWorkflowDocument(
                { scope: document.scope, key: document.key, version: document.version },
                document.data,
            );
        });
    }
}
