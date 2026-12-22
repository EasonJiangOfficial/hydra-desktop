import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changesSomething, cutOffLine } from '../changing.mjs';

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
