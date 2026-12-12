// Plan mode: read and think, change nothing. It is the cline plan/act split, and it is a guard rather
// than a promise - the mutating tools refuse while it is on, and the refusal names the mode.
import * as control from './control.js';

// Tools that change something: files, the repo, the box, money, or another person's screen.
export const MUTATING = new Set([
  'write_file', 'patch', 'run_shell', 'run_code', 'code_run', 'deploy', 'git_commit', 'git_push', 'git_add', 'git_branch',
  'send_email', 'send_file', 'whatsapp_send', 'notify_owner', 'slack', 'discord', 'submit_form', 'cloud_signup',
  'browser_click', 'browser_type', 'page_act', 'upload_file_to_page', 'ext_install', 'ext_remove', 'add_tool', 'remove_tool',
  'skill_manage', 'add_skill', 'memory', 'remember', 'forget', 'note_add', 'note_delete', 'kanban', 'schedule_job',
  'set_timer', 'cancel_timer', 'stop_job', 'start_job', 'crew_run', 'agent_spawn', 'remote_gpu', 'remote_shell',
  'farm_run', 'farm_task', 'hub_restore', 'hub_backup', 'secret_make', 'pair_approve', 'pair_deny', 'webhook_add',
  'webhook_remove', 'hook_add', 'hook_remove', 'worktree_prune', 'video_trim', 'video_convert', 'video_compress',
  'video_shorts', 'film_assemble', 'make_video', 'make_sound', 'image_resize', 'zip_files', 'make_office_file',
  'generate_image', 'speak', 'speak_kokoro', 'media_download', 'download_file', 'temp_mail_create', 'mcp_add', 'mcp_remove',
]);

export const isPlanMode = () => String(control.get('mode') || 'act') === 'plan';

// refusal(name) -> null when the tool may run, or the message that stops it.
export function refusal(name) {
  if (!isPlanMode()) return null;
  if (!MUTATING.has(String(name))) return null;
  return 'refused: plan mode is on, so ' + name + ' did not run. Plan mode is read-and-think only; say what you would do and ask him to turn plan mode off (/plan off) to carry it out.';
}

export async function planModeTool(a = {}) {
  const action = String(a.action || 'status');
  if (action === 'status') return 'plan mode is ' + (isPlanMode() ? 'ON - read and think only, ' + MUTATING.size + ' mutating tools refuse' : 'off - tools run normally');
  if (action === 'on') { control.set('mode', 'plan'); return 'plan mode is on: ' + MUTATING.size + ' mutating tools will refuse until it is turned off'; }
  if (action === 'off') { control.set('mode', 'act'); return 'plan mode is off: tools run normally again'; }
  return 'error: action is on, off or status.';
}

export const TOOLS_PLANMODE = [{
  type: 'function',
  function: {
    name: 'plan_mode',
    description: 'Turn plan mode on or off, or report it. In plan mode the mutating tools (write, shell, send, deploy, spend, schedule) refuse by name, so a plan can be worked out without anything changing.',
    parameters: { type: 'object', properties: { action: { type: 'string' } }, required: ['action'] },
  },
}];
export const PLANMODE_NAMES = new Set(TOOLS_PLANMODE.map((t) => t.function.name));
