import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftIcon, ArrowRightIcon, PencilIcon, SendIcon } from 'lucide-react';
import { validateAnswers, type AnswerValue, type Answers, type QuestionForm } from '@agent-platform/api-contracts';
import { LoadingButton, Notice, toast } from '@/components/app/kit';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Progress } from '@n0safe-labs/ui/components/shadcn/progress';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { invalidateRouters, orpc } from '@/lib/api';
import { activeSteps, draftKey, initialAnswers, loadDraft, reviewLines, saveDraft, stepErrors, stepQuestions } from '@/lib/question-form';
import { HtmlFrame } from './html-frame';
import { QuestionField } from './question-controls';

const DECIDE_FOR_ME = 'Continue with the best reasonable assumption and explain it in the final summary.';

/**
 * The agent's questions as a guided form: steps with conditions, a review before sending, a draft kept in this browser,
 * and every answer validated by the API against the form the agent asked (this component only helps the person get it right).
 */
export function QuestionFormView({ form, jobId, canAnswer, onSubmitted }: { form: QuestionForm; jobId: string; canAnswer: boolean; onSubmitted?: () => void }) {
    const queryClient = useQueryClient();
    const key = useMemo(() => draftKey(jobId, form), [jobId, form]);
    const [answers, setAnswers] = useState<Answers>(() => ({ ...initialAnswers(form), ...(loadDraft(key) ?? {}) }));
    const [pos, setPos] = useState(0);
    const [attempted, setAttempted] = useState(false);
    const [extra, setExtra] = useState('');
    const [problem, setProblem] = useState<string | null>(null);

    useEffect(() => saveDraft(key, answers), [key, answers]);

    const steps = activeSteps(form, answers);
    const multi = steps.length > 1;
    // Past the last step is the review; a one-step form has none.
    const atReview = multi && pos >= steps.length;
    const position = Math.min(pos, Math.max(0, steps.length - 1));
    const stepIndex = steps[position] ?? 0;
    const step = form.steps[stepIndex];
    const questions = stepQuestions(form, stepIndex, answers);
    const errors = attempted ? stepErrors(form, stepIndex, answers) : {};

    const set = (id: string, value: AnswerValue | undefined) =>
        setAnswers((previous) => {
            const next = { ...previous };
            if (value === undefined) delete next[id];
            else next[id] = value;
            return next;
        });

    const send = useMutation(
        orpc.agentJobs.answer.mutationOptions({
            onSuccess: () => {
                saveDraft(key, null);
                toast.success('Answers sent: the agent continues with them');
                void invalidateRouters(queryClient, 'agentJobs', 'projects');
                onSubmitted?.();
            },
            onError: (error) => setProblem(error.message),
        }),
    );

    const submit = () => {
        const checked = validateAnswers(form, answers);
        if (!checked.ok) {
            // Something is wrong on a step the person has passed: take them there.
            const bad = Object.keys(checked.errors)[0];
            const target = form.steps.findIndex((candidate) => candidate.questions.some((question) => question.id === bad));
            setAttempted(true);
            setPos(Math.max(0, steps.indexOf(target)));
            return;
        }
        setProblem(null);
        send.mutate({ jobId, answers: checked.clean, ...(extra.trim() ? { answer: extra.trim() } : {}) });
    };

    const next = () => {
        if (Object.keys(stepErrors(form, stepIndex, answers)).length) {
            setAttempted(true);
            return;
        }
        setAttempted(false);
        setPos(position + 1);
    };

    const last = !multi || position === steps.length - 1;
    const percent = multi ? (Math.min(pos, steps.length) / steps.length) * 100 : 100;
    const review = atReview ? reviewLines(form, answers) : null;

    return (
        <form
            className="grid gap-4"
            noValidate
            onSubmit={(event) => {
                event.preventDefault();
                if (!canAnswer || send.isPending) return;
                if (atReview || !multi) submit();
                else next();
            }}
        >
            {form.title || form.intro ? (
                <div className="grid gap-1">
                    {form.title ? <p className="text-base font-semibold">{form.title}</p> : null}
                    {form.intro ? <p className="text-sm text-muted-foreground">{form.intro}</p> : null}
                </div>
            ) : null}

            {multi ? (
                <div className="grid gap-1.5" aria-live="polite">
                    <p className="text-xs font-medium text-muted-foreground">{atReview ? 'Review your answers' : `Step ${position + 1} of ${steps.length}${step?.title ? `: ${step.title}` : ''}`}</p>
                    <Progress value={percent} aria-label="Progress" />
                </div>
            ) : null}

            {!canAnswer ? <Notice tone="info">Read-only access: only an administrator can answer for the agent.</Notice> : null}

            {review ? (
                <div className="grid gap-3">
                    <ul className="grid gap-2">
                        {review.lines.map((line) => (
                            <li key={line.id} className="flex items-start justify-between gap-3 rounded-md border bg-card px-3 py-2 text-sm">
                                <div className="min-w-0">
                                    <p className="text-xs text-muted-foreground">{line.label}</p>
                                    <p className="whitespace-pre-wrap break-words">{line.text}</p>
                                </div>
                                <Button type="button" size="xs" variant="ghost" onClick={() => setPos(Math.max(0, steps.indexOf(line.step)))}><PencilIcon /> Edit</Button>
                            </li>
                        ))}
                    </ul>
                    {Object.keys(review.errors).length ? <Notice tone="warn">Some answers still need attention: go back and fix them.</Notice> : null}
                </div>
            ) : (
                <div className="grid gap-5">
                    {step?.description ? <p className="text-sm text-muted-foreground">{step.description}</p> : null}
                    {step?.html ? <HtmlFrame html={step.html} title={`About: ${step.title || 'this step'}`} /> : null}
                    {questions.map((question) => (
                        <QuestionField key={question.id} question={question} value={answers[question.id]} onChange={(value) => set(question.id, value)} error={errors[question.id]} disabled={!canAnswer} />
                    ))}
                </div>
            )}

            {(atReview || last) ? (
                <details className="text-sm">
                    <summary className="cursor-pointer text-muted-foreground">Add something in your own words</summary>
                    <Textarea aria-label="In your own words" className="mt-2 min-h-20 bg-background" maxLength={10000} disabled={!canAnswer} value={extra} onChange={(event) => setExtra(event.target.value)} />
                </details>
            ) : null}

            {problem ? <Notice tone="err" title="The answers were not accepted">{problem}</Notice> : null}

            <div className="flex flex-wrap items-center gap-2">
                {multi && position > 0 && !atReview ? <Button type="button" variant="outline" size="sm" onClick={() => { setAttempted(false); setPos(position - 1); }}><ArrowLeftIcon /> Back</Button> : null}
                {atReview ? <Button type="button" variant="outline" size="sm" onClick={() => setPos(steps.length - 1)}><ArrowLeftIcon /> Back</Button> : null}
                {multi && !last && !atReview ? <Button type="submit" size="sm" disabled={!canAnswer}>Next <ArrowRightIcon /></Button> : null}
                {multi && last && !atReview ? <Button type="button" size="sm" disabled={!canAnswer} onClick={() => { if (Object.keys(stepErrors(form, stepIndex, answers)).length) setAttempted(true); else setPos(steps.length); }}>Review <ArrowRightIcon /></Button> : null}
                {atReview || !multi ? <LoadingButton type="submit" size="sm" disabled={!canAnswer} loading={send.isPending}><SendIcon /> Send answers</LoadingButton> : null}
                <Button type="button" size="sm" variant="ghost" disabled={!canAnswer || send.isPending} onClick={() => send.mutate({ jobId, answer: DECIDE_FOR_ME })}>Let it decide</Button>
            </div>
        </form>
    );
}
