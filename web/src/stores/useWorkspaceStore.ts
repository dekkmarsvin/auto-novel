import type {
  GptPipelineWorker,
  GptWorker,
  WorkspaceTranslatorId,
  SakuraWorker,
  TranslateJob,
  TranslateJobRecord,
} from '@/model/Translator';
import { migrateGptProfile } from '@/model/Translator';
import { createGlobalState } from '@vueuse/core';
import { useLocalStorage } from '@/util';

import { LSKey } from './key';
import { addWorkspaceJob } from './workspaceJob';
import { migrateGptWorkers } from './migrateGptWorkers';
import { useGptPipelinePersistence } from './gptPipelinePersistence';
import { browserWorkspaceLocks } from './workspaceLock';

// 旧版 uncompletedJobs 已无人读取，但读写时原样保留，不得从浏览器中清除。
interface Workspace<T> {
  workers: T[];
  jobs: TranslateJobRecord[];
}

const createWorkspaceStore = <W extends GptWorker | SakuraWorker>(
  id: string,
  workers: W[],
  migrate?: (ref: Ref<Workspace<W>>) => void,
  persistence?: ReturnType<typeof useGptPipelinePersistence<Workspace<W>>>,
) => {
  const ref =
    persistence?.ref ??
    useLocalStorage<Workspace<W>>(id, {
      workers,
      jobs: [],
    });

  if (migrate) {
    migrate(ref);
  }

  const addWorker = (worker: W) => {
    ref.value.workers.push(worker);
  };
  const updateWorker = (oldId: string, worker: W) => {
    const workers = ref.value.workers;
    const index = workers.findIndex((w) => w.id === oldId);
    if (index < 0 || workers.some((w, i) => i !== index && w.id === worker.id))
      return false;
    workers[index] = worker;
    return true;
  };
  const deleteWorker = (id: string) => {
    ref.value.workers = ref.value.workers.filter((w) => w.id !== id);
  };

  const addJob = (job: TranslateJob, shouldTop = false) => {
    if (!shouldTop) return addWorkspaceJob(ref.value.jobs, job);
    // 重新排队并置顶时，只向同步监听器发布最终顺序。
    const jobs = [...ref.value.jobs];
    if (!addWorkspaceJob(jobs, job, true)) return false;
    ref.value.jobs = jobs;
    return true;
  };
  const deleteJobs = (matches: (job: TranslateJobRecord) => boolean) => {
    const jobs = ref.value.jobs;
    const remaining = jobs.filter((job) => !matches(job));
    if (remaining.length !== jobs.length) ref.value.jobs = remaining;
  };
  const moveJob = (task: string, position: 'top' | 'bottom') => {
    const jobs = [...ref.value.jobs];
    const index = jobs.findIndex((job) => job.task === task);
    if (index < 0) return;
    const [job] = jobs.splice(index, 1);
    if (position === 'top') jobs.unshift(job);
    else jobs.push(job);
    ref.value.jobs = jobs;
  };

  return {
    ref,
    storageReady: persistence?.ready ?? shallowRef(true),
    persistenceError: persistence?.error ?? shallowRef<string>(),
    initialized: persistence?.initialized ?? Promise.resolve(),
    persisted: persistence?.persisted ?? (() => Promise.resolve(true)),
    //
    addWorker,
    updateWorker,
    deleteWorker,
    addJob,
    deleteJob: (task: string) => deleteJobs((job) => job.task === task),
    deleteJobs,
    moveJob,
  };
};

const createGptWorkspaceStore = () =>
  // Jobs remain shared with Pipeline; retain retired worker/history bytes.
  createWorkspaceStore<GptWorker>(LSKey.WorkspaceGpt, []);

const createGptPipelineWorkspaceStore = () => {
  const locks = browserWorkspaceLocks();
  const persistence = useGptPipelinePersistence<Workspace<GptPipelineWorker>>(
    { workers: [], jobs: [] },
    {
      locks,
      normalize: ({ workers }) => workers.forEach(migrateGptProfile),
      initialize: () => migrateGptWorkers(window.localStorage, locks),
    },
  );
  return createWorkspaceStore<GptPipelineWorker>(
    LSKey.WorkspaceGptPipeline,
    [],
    undefined,
    persistence,
  );
};

const createSakuraWorkspaceStore = () =>
  createWorkspaceStore<SakuraWorker>(
    LSKey.WorkspaceSakura,
    [
      { id: '共享', endpoint: 'https://sakura-share.one' },
      { id: '本机', endpoint: 'http://127.0.0.1:8080' },
      { id: 'AutoDL', endpoint: 'http://127.0.0.1:6006' },
    ],
    (workspace) => {
      // 2025-2-21
      if (
        workspace.value.workers.find(
          (it) => it.endpoint === 'https://sakura-share.one',
        ) === undefined
      ) {
        workspace.value.workers.unshift({
          id: '共享',
          endpoint: 'https://sakura-share.one',
        });
      }
    },
  );

// 保存与跨标签页同步需要在页面卸载后继续运行。
export const useGptWorkspaceStore = createGlobalState(createGptWorkspaceStore);
export const useGptPipelineWorkspaceStore = createGlobalState(
  createGptPipelineWorkspaceStore,
);
export const useSakuraWorkspaceStore = createGlobalState(
  createSakuraWorkspaceStore,
);

export function useWorkspaceStore(
  type: WorkspaceTranslatorId | 'gpt-pipeline',
) {
  if (type === 'gpt') {
    return useGptWorkspaceStore();
  } else if (type === 'gpt-pipeline') {
    return useGptPipelineWorkspaceStore();
  } else if (type === 'sakura') {
    return useSakuraWorkspaceStore();
  } else {
    return type satisfies never;
  }
}
