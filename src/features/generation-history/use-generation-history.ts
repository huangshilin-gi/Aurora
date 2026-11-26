'use client';

import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import type { WorkflowNode } from '@/lib/workflow-types';
import { collectGenerationHistory } from './history';
import type { GenerationHistoryEntry } from './types';

export function useGenerationHistory(nodes: WorkflowNode[], initial: GenerationHistoryEntry[] = []) {
  const [archive, setArchive] = useState(initial);
  const entries = useMemo(() => collectGenerationHistory(archive, nodes), [archive, nodes]);
  useLayoutEffect(() => { if (entries !== archive) setArchive(entries); }, [entries, archive]);
  // Capture the current store before deletion too, including changes React has not rendered yet.
  const capture = useCallback((current: WorkflowNode[]) => setArchive((saved) => collectGenerationHistory(saved, current)), []);
  return { entries, capture };
}
