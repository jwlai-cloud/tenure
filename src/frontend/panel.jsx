import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Text, Stack, Inline, Button, SectionMessage, Spinner, Heading, Lozenge, Em } from '@forge/react';
import { invoke } from '@forge/bridge';
import { AgentTimeline } from '@codegeist/agent/timeline.jsx';

const WAITING = 'Waiting for the queue. Tenure tries again within about 10 minutes; click Refresh then.';
const APPEARANCE = { Probation: 'removed', Supervised: 'moved', Trusted: 'success' };
const LABEL = { completed: 'Done', merged_clean: 'Merged clean', changes_requested: 'Sent back', reopened: 'Reopened', reopen_unreviewed: 'Reopened (not reviewed)', taken_over: 'Taken over', reverted: 'Reverted', build_failed: 'Broke build' };

const App = () => {
  const [state, setState] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [decideError, setDecideError] = useState(null);
  const load = () => invoke('getPanel').then(setState).catch((e) => setError(e.message ?? String(e)));
  useEffect(() => void load(), []);

  // Poll while a review is working.
  // Stops after about 2 minutes; a failed poll keeps what is shown.
  const working = [...(state?.reviews ?? []), state?.brief].some((v) => v && ['queued', 'running'].includes(v.status));
  useEffect(() => {
    if (!working) return undefined;
    let polls = 0;
    const timer = setInterval(() => {
      if (++polls > 30) return clearInterval(timer);
      invoke('getPanel').then(setState).catch(() => {});
    }, 4000);
    return () => clearInterval(timer);
  }, [working]);

  const decide = async (name, runId, callId) => {
    setBusy(true);
    setDecideError(null);
    try {
      const reviews = await invoke(name, { runId, callId });
      setState((s) => ({ ...s, reviews }));
      setTimeout(load, 3000);
    } catch (e) {
      setDecideError(e.message ?? String(e));
    } finally {
      setBusy(false);
    }
  };

  if (error) return <SectionMessage appearance="error" title="Tenure could not load"><Text>{error}</Text></SectionMessage>;
  if (!state) return <Spinner label="Loading" />;
  const { record, workType, assignee, peers, run, reviews = [], brief } = state;

  return (
    <Stack space="space.150">
      {record ? (
        <Stack space="space.100">
          <Inline space="space.100" alignBlock="center">
            <Heading as="h3" size="large">{record.agentName}</Heading>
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
              <Heading as="h4" size="medium">Recent outcomes</Heading>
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

      {brief && (
        <Stack space="space.050">
          <Heading as="h4" size="medium">Mission brief</Heading>
          {['queued', 'running'].includes(brief.status) && <Text>{brief.waiting ? WAITING : 'Preparing the brief…'}</Text>}
          {/* The summary repeats the cited bullets, so show it only when there are none, or when it is a failed-read note. */}
          {brief.status === 'done' && brief.summary && (brief.summaryFailed || !brief.claims?.length) && <Text>{brief.summaryFailed ? `Could not read: ${brief.summary}` : brief.summary}</Text>}
          {brief.status === 'done' &&
            brief.claims.map((c, i) => (
              <Text key={i}>
                {c.failed ? <>• Could not read: <Em>{c.text}</Em></> : <>• {c.text} {c.sources.length ? <Em>({c.sources.join(', ')})</Em> : null}</>}
              </Text>
            ))}
          {['stopped', 'failed'].includes(brief.status) && <Text>The brief could not be prepared. The agent gets the rule-built brief instead.</Text>}
        </Stack>
      )}

      {reviews.map((v) => (
        <Stack key={v.runId} space="space.100">
          <Heading as="h4" size="medium">Outcome review: {v.event === 'taken_over' ? 'taken over by a person' : 'reopened'}</Heading>
          {v.waiting && <Text>{WAITING}</Text>}
          {v.answer?.summary && <Text>{v.summaryFailed ? `Could not read: ${v.answer.summary}` : v.answer.summary}</Text>}
          <AgentTimeline view={v} busy={busy} onApprove={(callId) => decide('approveReview', v.runId, callId)} onReject={(callId) => decide('rejectReview', v.runId, callId)} />
        </Stack>
      ))}
      {decideError && <SectionMessage appearance="error" title="Could not save your decision"><Text>{decideError}</Text></SectionMessage>}

      {run?.outcome && (
        <Stack space="space.050">
          <Heading as="h4" size="medium">Last test agent run</Heading>
          <Text>check_autonomy: {run.decision?.decision}. {run.outcome}</Text>
        </Stack>
      )}

      {run?.reported?.length > 0 && (
        <Stack space="space.050">
          <Heading as="h4" size="medium">Runs reported by agents</Heading>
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
          <Heading as="h4" size="medium">Agents on {workType} work</Heading>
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
