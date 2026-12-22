import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changesSomething, createChanging, cutOffLine } from '../changing.mjs';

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
  for (const tool of ['find_and_replace', 'search_and_replace', 'check_off_item', 'check_item', 'check_in', 'checkOut', 'get_then_archive', 'read_or_reset']) assert.ok(changesSomething('use_connection', { server: 'docs', tool }), tool);
  for (const tool of ['check_status', 'check_availability', 'find_rows', 'search_and_list', 'get_message', 'hydra_list_tasks']) assert.ok(!changesSomething('use_connection', { server: 'docs', tool }), tool);
  for (const kind of ['type', 'copy', 'open', 'handoff']) assert.ok(changesSomething('draw', { beats: [{ marks: [{ kind: 'arrow' }] }, { marks: [{ kind }] }] }), kind);
  assert.ok(!changesSomething('draw', { beats: [{ marks: [{ kind: 'arrow' }] }] }));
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
