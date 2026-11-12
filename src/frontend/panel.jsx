import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Text, Stack, Inline, Button, SectionMessage, Spinner, Heading, Lozenge, Em } from '@forge/react';
import { invoke } from '@forge/bridge';

const APPEARANCE = { Probation: 'removed', Supervised: 'moved', Trusted: 'success' };
const LABEL = { completed: 'Done', merged_clean: 'Merged clean', changes_requested: 'Sent back', reopened: 'Reopened', taken_over: 'Taken over', reverted: 'Reverted', build_failed: 'Broke build' };

const App = () => {
  const [state, setState] = useState(null);
  const [error, setError] = useState(null);
  const load = () => invoke('getPanel').then(setState).catch((e) => setError(e.message ?? String(e)));
  useEffect(() => void load(), []);

  if (error) return <SectionMessage appearance="error" title="Tenure could not load"><Text>{error}</Text></SectionMessage>;
  if (!state) return <Spinner label="Loading" />;
  const { record, workType, assignee, peers, run } = state;

  return (
    <Stack space="space.150">
      {record ? (
        <Stack space="space.100">
          <Inline space="space.100" alignBlock="center">
            <Heading as="h3">{record.agentName}</Heading>
            <Lozenge appearance={APPEARANCE[record.level]} isBold>{record.level}</Lozenge>
          </Inline>
          <Text>Work type: {workType}</Text>
          <Text>{record.summary}</Text>
          {record.level === 'Probation' && (
            <SectionMessage appearance="warning" title="Gate on">
              <Text>Tenure blocks moving this work item to Done while it is assigned to this agent.</Text>
            </SectionMessage>
          )}
          {record.recent.length > 0 && (
            <Stack space="space.050">
              <Heading as="h4">Recent outcomes</Heading>
              {record.recent.map((s, i) => (
                <Text key={i}>
                  {LABEL[s.type] ?? s.type} · {s.issueKey ?? ''} {s.note ? <Em>{s.note}</Em> : null}
                </Text>
              ))}
            </Stack>
          )}
        </Stack>
      ) : (
        <SectionMessage appearance="information" title="No AI agent assigned">
          <Text>{assignee ? `${assignee.name} is a person, so Tenure has no record to show.` : 'Assign this work item to an AI agent to see its track record.'} Work type: {workType}.</Text>
        </SectionMessage>
      )}

      {run?.outcome && (
        <Stack space="space.050">
          <Heading as="h4">Last test agent run</Heading>
          <Text>check_autonomy: {run.decision?.decision}. {run.outcome}</Text>
        </Stack>
      )}

      {run?.reported?.length > 0 && (
        <Stack space="space.050">
          <Heading as="h4">Runs reported by agents</Heading>
          {run.reported.slice(-3).reverse().map((r, i) => (
            <Text key={i}>
              {new Date(r.at).toLocaleString()}: {r.summary}
              {r.testsRun ? ` Tests: ${r.testsRun}` : ''}
              {r.prLink ? ` PR: ${r.prLink}` : ''}
            </Text>
          ))}
        </Stack>
      )}

      {peers.length > 0 && (
        <Stack space="space.050">
          <Heading as="h4">Agents on {workType} work</Heading>
          {peers.map((p, i) => (
            <Inline key={i} space="space.100" alignBlock="center">
              <Lozenge appearance={APPEARANCE[p.level]}>{p.level}</Lozenge>
              <Text>{p.agentName}: {p.summary}</Text>
            </Inline>
          ))}
        </Stack>
      )}
      <Inline>
        <Button appearance="subtle" onClick={load}>Refresh</Button>
      </Inline>
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
