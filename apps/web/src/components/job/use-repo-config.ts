import { useQuery } from '@tanstack/react-query';
import { orpc } from '@/lib/api';
import type { JobDetail } from '@/components/session/use-job-session';

/** The policy of the job's work scope: where the step cap and the sub-agent switch live. One cached query for the whole page. */
export function useRepoConfig(job: Pick<JobDetail, 'sourcePlugin' | 'sourceScope'>) {
    const configs = useQuery({ ...orpc.agentJobs.listRepositories.queryOptions({ input: {} }), staleTime: 60_000 });
    const config = configs.data?.repositories.find((entry) => entry.sourcePlugin === job.sourcePlugin && entry.repositoryFullName === job.sourceScope);
    return { configs, config };
}
