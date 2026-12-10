// "Agent run" timeline for UI Kit (@forge/react). Feed it agent.view(runId) (or timelineRows) from a resolver.
//   import { AgentTimeline } from '@codegeist/agent/timeline.jsx';
//   <AgentTimeline view={view} onApprove={(callId) => invoke('approve', { runId, callId })} onReject={...} />
import React from 'react';
import { Stack, Inline, Text, Lozenge, Button, Heading, Strong, SectionMessage, User } from '@forge/react';

const STATUS = { done: 'success', stopped: 'moved', failed: 'removed', cancelled: 'removed', awaiting_approval: 'new', running: 'inprogress', queued: 'default' };

export const AgentTimeline = ({ view, onApprove, onReject, busy = false }) => {
  if (!view) return <Text>No run yet.</Text>;
  return (
    <Stack space="space.150">
      <Inline space="space.100" alignBlock="center">
        <Heading as="h3">Agent run</Heading>
        <Lozenge appearance={STATUS[view.status] ?? 'default'}>{(view.status ?? '').replace('_', ' ')}</Lozenge>
        {view.usage && <Text>{view.usage.in + view.usage.out} tokens, about ${(view.costUsd ?? 0).toFixed(4)}</Text>}
      </Inline>
      {view.rows.map((r, i) => (
        <Inline key={i} space="space.100" alignBlock="start">
          <Lozenge appearance={r.tone}>{r.label}</Lozenge>
          {r.by && <User accountId={r.by} />}
          <Text>{r.text ?? ''}</Text>
        </Inline>
      ))}
      {view.pending.map((p) => (
        <SectionMessage key={p.callId} appearance="warning" title={`Approve ${p.tool}?`}>
          <Text><Strong>{p.effect}</Strong>: {p.text ?? JSON.stringify(p.args)}</Text>
          {p.text && p.text !== JSON.stringify(p.args) && <Text>Exact change: {JSON.stringify(p.args)}</Text>}
          <Inline space="space.100">
            <Button appearance="primary" isDisabled={busy} onClick={() => onApprove?.(p.callId)}>Approve</Button>
            <Button isDisabled={busy} onClick={() => onReject?.(p.callId)}>Reject</Button>
          </Inline>
        </SectionMessage>
      ))}
    </Stack>
  );
};
