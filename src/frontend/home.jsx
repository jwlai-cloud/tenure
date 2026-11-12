import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Text, Stack, Inline, Button, SectionMessage, Spinner, Heading, Lozenge, DynamicTable, Code } from '@forge/react';
import { invoke } from '@forge/bridge';

const APPEARANCE = { Probation: 'removed', Supervised: 'moved', Trusted: 'success' };

const App = () => {
  const [state, setState] = useState(null);
  const [error, setError] = useState(null);
  const [progress, setProgress] = useState(null);
  const load = () => invoke('getHome').then(setState).catch((e) => setError(e.message ?? String(e)));
  useEffect(() => void load(), []);

  const loadDemo = async () => {
    setError(null);
    try {
      setProgress('Creating project…');
      await invoke('demoProject');
      setProgress('Seeding agent history…');
      await invoke('demoHistory');
      setProgress('Creating work items…');
      const issues = await invoke('demoIssues');
      setProgress('Adding the Tenure gate to the Done transition…');
      let gate;
      try {
        const g = await invoke('demoGate');
        const manual = 'Add it by hand: project settings, Workflows, Done transition, Validate details, Tenure autonomy gate (team-managed: space settings, Work types, Edit workflow).';
        if (g.added) gate = 'Tenure gate added to the Done transition.';
        else if (g.doneTransitions) gate = 'Tenure gate already on the Done transition.';
        else if (g.skipped?.length) gate = `The project's workflow is shared with other projects, so Tenure did not change it. ${manual}`;
        else gate = `No transition into Done found. ${manual}`;
      } catch (e) {
        // Not fatal: the rest of the demo works; the gate can be added by hand (README).
        gate = `Could not add the Tenure gate (${e.message ?? e}). Add it by hand: project settings, Workflows, Done transition, Validate details, Tenure autonomy gate.`;
      }
      setProgress(`Done. Created ${issues.map((i) => `${i.key} (${i.workType})`).join(', ')}. ${gate} Assign the work items to Tenure Test Agent.`);
      await load();
    } catch (e) {
      setProgress(null);
      setError(e.message ?? String(e));
    }
  };

  if (!state && !error) return <Spinner label="Loading" />;
  const rows = (state?.records ?? []).map((r, i) => ({
    key: String(i),
    cells: [
      { content: r.agentName ?? r.agentId },
      { content: r.workType },
      { content: <Lozenge appearance={APPEARANCE[r.level]}>{r.level}</Lozenge> },
      { content: r.summary },
    ],
  }));

  return (
    <Stack space="space.200">
      <Heading as="h2">Tenure: earned autonomy for AI teammates</Heading>
      {error && <SectionMessage appearance="error" title="Something went wrong"><Text>{error}</Text></SectionMessage>}
      <Inline space="space.100" alignBlock="center">
        <Button appearance="primary" onClick={loadDemo} isDisabled={!!progress && !progress.startsWith('Done')}>Load demo data</Button>
        {progress && <Text>{progress}</Text>}
      </Inline>
      <DynamicTable head={{ cells: [{ content: 'Agent' }, { content: 'Work type' }, { content: 'Level' }, { content: 'Record' }] }} rows={rows} emptyView="No agent history yet. Load demo data or assign work to an agent." />
      <Stack space="space.050">
        <Heading as="h4">Agent identity check</Heading>
        <Text>Test agent account: {state?.testAgent ? <Code>{`${state.testAgent.accountId} accountType=${state.testAgent.accountType} appType=${state.testAgent.appType}`}</Code> : 'not found yet'}</Text>
        <Text>Last assignee seen: {state?.lastAssignee ? <Code>{`${state.lastAssignee.issueKey} → ${state.lastAssignee.name} accountType=${state.lastAssignee.accountType} appType=${state.lastAssignee.appType}`}</Code> : 'none yet'}</Text>
      </Stack>
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
