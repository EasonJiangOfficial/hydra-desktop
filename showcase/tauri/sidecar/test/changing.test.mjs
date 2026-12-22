import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changesSomething, createChanging, cutOffLine, outcomeOf } from '../changing.mjs';

test('a tool that sends, writes, clicks or is not known changes something, and a read does not', () => {
  for (const [name, args] of [['act_in_app'], ['write_file'], ['open'], ['remember_commitment'], ['send_agent'], ['use_connection', { server: 'gmail', tool: 'send_message' }], ['use_connection', {}], ['mcp__claude_ai_Gmail__create_draft'], ['mcp__notes__getAndDelete'], ['something_new']])
    assert.ok(changesSomething(name, args), name);
  for (const [name, args] of [['read_window'], ['take_screenshot'], ['web_search'], ['list_files'], ['mcp__claude_ai_Gmail__search_threads'], ['use_connection', { server: 'gmail', tool: 'listMessages' }]])
    assert.ok(!changesSomething(name, args), name);
});

test('the line says what was cut off and that it may have happened', () => {
  assert.equal(cutOffLine('use_connection', { server: 'slack', tool: 'post_message' }), 'I stopped while sending the message. It may have gone out. Should I check?');
  assert.equal(cutOffLine('mcp__claude_ai_Gmail__send_message', { to: ['Ana'] }), 'I stopped while sending the mail to Ana. It may have gone out. Should I check?');
  assert.equal(cutOffLine('use_connection', { server: 'drive', tool: 'delete_file' }), 'I stopped while deleting something. It may already be gone. Should I check?');
  assert.equal(cutOffLine('act_in_app', { steps: [] }), 'I stopped partway through a step. It may already be done. Should I check?');
});

test('a read verb in front of a change, a ticked box and a drawing that acts all change something', () => {
  for (const tool of ['find_and_replace', 'search_and_replace', 'check_off_item', 'check_item', 'check_in', 'checkOut', 'get_then_archive', 'read_or_reset', 'list_unsubscribe', 'search_replace', 'count_reset', 'list_add_item']) assert.ok(changesSomething('use_connection', { server: 'docs', tool }), tool);
  for (const tool of ['check_status', 'check_availability', 'find_rows', 'search_and_list', 'get_message', 'hydra_list_tasks']) assert.ok(!changesSomething('use_connection', { server: 'docs', tool }), tool);
  for (const kind of ['type', 'copy', 'open', 'handoff']) assert.ok(changesSomething('draw', { beats: [{ marks: [{ kind: 'arrow' }] }, { marks: [{ kind }] }] }), kind);
  assert.ok(!changesSomething('draw', { beats: [{ marks: [{ kind: 'arrow' }] }] }));
});

test('what went out is called what it is, and a move or a transfer is never called a message', () => {
  const told = (tool, args, result = 'ok') => { const c = createChanging(); c.start('1', 'use_connection', { server: 'app', tool, args }); const may = c.mayHave()[0]; c.end('1', false, result); return [may, c.unfinished('')]; };
  const rest = " The rest of your request isn't finished.";
  for (const [tool, args, thing] of [['send_invoice', {}, 'invoice'], ['send_invoice', { to: 'ana@example.com' }, 'invoice to ana'], ['publish_page', {}, 'page'], ['publishVideo', {}, 'video'], ['send_email', {}, 'mail'], ['send_message', { to: 'ana@example.com' }, 'mail to ana'], ['post_message', {}, 'message']])
    assert.deepEqual(told(tool, args), [`The ${thing} may already have gone out.`, `I sent the ${thing}.${rest}`], tool);
  for (const [tool, args] of [['move_event', { to: '3 pm' }], ['create_transfer', { to: 'Ben Torres' }]]) assert.deepEqual(told(tool, args), ['Part of it may already be done.', `One step is done.${rest}`], tool);
  for (const result of ['{"successful":false,"error":"invalid_grant","data":{}}', '{"data":{},"success": false}', { ok: false }]) assert.equal(told('send_message', {}, result)[1], `Sending the message gave an error.${rest}`);
  for (const result of ['{"successful":true}', '{"body":"{\\"successful\\":false}"}']) assert.equal(told('send_message', {}, result)[1], `I sent the message.${rest}`);
});

test('only a step that was refused leaves the request free to start again', () => {
  const c = createChanging();
  c.start('n', 'act_in_app', {}); c.end('n', true, 'Alex said no, so nothing ran.'); assert.equal(c.started, false);
  c.start('p', 'act_in_app', {}); c.end('p', true, 'Alex said no, so I stopped (done first: clicked "Save"). Nothing after it ran.'); assert.equal(c.started, true);
});

test('an early end tells what is done, what gave an error and what may have happened, and never calls a draft sent', () => {
  const c = createChanging(), mail = (tool, to) => ['use_connection', { server: 'gmail', tool, args: { to } }];
  assert.equal(c.started, false);
  c.start('r', 'read_window'); assert.equal(c.started, false);
  c.start('d', ...mail('create_draft', 'ana@example.com')); assert.equal(c.end('d', false, 'Saved.'), true);
  assert.equal(c.end('d', false), false, 'a second end is not another step');
  assert.equal(c.unfinished('Limit.'), "One step is done. Limit. The rest of your request isn't finished.");
  c.start('s', ...mail('send_message', 'ben@example.com')); c.end('s', true, 'timed out');
  c.start('n', 'act_in_app', {}); c.end('n', true, 'Alex said no, so I stopped (done first: clicked "Save"). Nothing after it ran.');
  c.start('x', ...mail('trash_message')); assert.equal(c.running, 1);
  c.start('q', ...mail('send_message', 'cleo@example.com')); c.end('q', true, "Alex said no, so send_message didn't run.");
  assert.deepEqual(c.mayHave(), ['Part of it may already be done.', 'The mail to ben may already have gone out.', 'Part of it may already be done.', 'Something may already be deleted.']);
  assert.equal(c.unfinished('Limit.'), "One step is done. Sending the mail to ben gave an error. One step gave an error partway. I stopped while deleting something. It may already be gone. Limit. The rest of your request isn't finished. Should I check what went through?");
  c.clear(); assert.equal(c.started, false); assert.equal(c.cutOff(), null);
});

const connector = (tool, more) => ['use_connection', { server: 'app', tool, args: JSON.stringify({ to: 'ana@example.com', ...more }) }];
const SEND = connector('send_message'), POST = connector('publish_post'), PAY = ['use_connection', { server: 'bank', tool: 'create_payment', args: '{}' }];
const DELETE = ['use_connection', { server: 'drive', tool: 'delete_file', args: '{}' }], INVITE = ['mcp__claude_ai_Google_Calendar__create_event', { attendees: ['ana@example.com'] }];
const block = (value) => JSON.stringify([{ type: 'text', text: JSON.stringify(value) }]);
for (const [kind, line, results] of [
  ['waiting', /^The (?:mail|message|post|page) to ana is waiting for a yes\.$|^(?:The delete|One step) is waiting for a yes\.$/, ['{"status":"pending_approval"}', '{"success":true,"data":{"status":"PENDING_APPROVAL"}}', block({ state: 'awaiting approval' }), '{"needsApproval":true,"approvalId":"a"}', '{"approval":"pending","id":7}', 'Result:\n{"status":"needs_approval"}\nEnd', 'This needs approval first.', 'It was not sent. It is waiting for your approval.', '[{"status":"done"},{"status":"approval_required"}]', { structuredContent: { status: 'pending_approval' } }]],
  ['declined', /declined/, ['{"status":"declined"}', '{"success":false,"status":"rejected"}', block({ result: { status: 'denied' } }), 'The request was declined.']],
  ['failed', /gave an error/, ['{"status":"failed"}', '{"successful":false}', block({ status: 'error' }), 'Error: no such address', 'It could not be sent.']],
  ['done', null, ['{"status":"sent","id":"1"}', '{"id":"1","labelIds":["SENT"]}', 'Done.', 'Saved with the note “needs your approval”.', '{"id":"1","attendees":[{"status":"needs_approval"}],"body":"this is pending approval"}']],
]) test(`a send, a post, a payment, a delete and an invite that come back ${kind} are told apart from done`, () => {
  for (const [name, args] of [SEND, POST, PAY, DELETE, INVITE]) for (const result of results) {
    const c = createChanging(), why = `${args.tool ?? name}: ${JSON.stringify(result)}`;
    c.start('a', name, args); c.end('a', false, result);
    assert.equal(outcomeOf(name, args, false, result), kind, why);
    const said = c.unfinished('Stopped.');
    if (kind === 'done') { assert.match(said, /^(?:I sent |The delete is done|One step is done)/, why); assert.equal(c.notDone('a'), null); continue; }
    assert.doesNotMatch(said, /\bI sent\b|\bis done\b|\bare done\b/, why);
    if (kind === 'failed') { assert.match(said, line, why); continue; }
    assert.match(c.notDone('a'), line, why);
    assert.ok(said.startsWith(c.notDone('a')), why);
    assert.ok(c.started, 'no other model does it a second time');
    assert.deepEqual(c.mayHave(), kind === 'waiting' ? [c.notDone('a')] : [], why);
  }
});

test('a send, a post, a payment, a delete and an invite with no clear answer are never called done', () => {
  for (const [[name, args], results, line] of [
    [SEND, ['{"status":"queued"}', '{"status":"pending"}', '{"sent":false}', '', '{}', 'Sent to the page, which needs approval.'], "I can't tell if the message to ana went out."],
    [POST, ['{"status":"processing"}'], "I can't tell if the message to ana went out."],
    [PAY, ['{"status":"pending"}'], null], [DELETE, ['{"status":"queued"}'], "I can't tell if the delete went through."],
    [['use_connection', { server: 'cal', tool: 'send_invite', args: '{"to":"ana@example.com"}' }], ['{"status":"unknown"}'], null],
  ]) for (const result of results) {
    const c = createChanging();
    c.start('a', name, args); c.end('a', false, result);
    assert.equal(outcomeOf(name, args, false, result), 'unknown', `${args.tool}: ${result}`);
    assert.match(c.notDone('a'), /^I can't tell if .* went (?:out|through)\.$/);
    if (line) assert.equal(c.notDone('a').replace('mail', 'message'), line);
    assert.doesNotMatch(c.unfinished('Stopped.'), /\bI sent\b|\bis done\b/);
    assert.match(c.mayHave()[0], /may already/);
  }
});

test('what a read lists, a no to an invitation and a made task keep their own meaning', () => {
  assert.equal(outcomeOf('use_connection', { server: 'bank', tool: 'get_invoice' }, false, '{"status":"pending_approval"}'), 'done');
  assert.equal(outcomeOf('mcp__claude_ai_Google_Calendar__respond_to_event', { response: 'declined' }, false, '{"status":"declined"}'), 'done');
  assert.equal(outcomeOf('use_connection', { server: 'todo', tool: 'create_task' }, false, '{"status":"pending"}'), 'done');
  assert.equal(outcomeOf('mcp__claude_ai_Google_Calendar__delete_event', {}, false, '{"status":"cancelled"}'), 'done');
  assert.equal(outcomeOf('act_in_app', {}, true, 'Hydra needs permission to use Accessibility.'), 'failed');
  assert.equal(outcomeOf(...SEND, true, "Alex said no, so send_message didn't run."), 'refused');
});
