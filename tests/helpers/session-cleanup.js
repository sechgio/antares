module.exports = function sessionCleanup(method) {
  if (method === 'agent_internal_approvals_deny_session') return { denied: 0 };
  if (method === 'agent_internal_grants_revoke') return { revoked: 0 };
  if (method === 'agent_internal_shell_jobs_cancel_session') return { cancelled: 0 };
  if (method === 'agent_internal_effects') return { dispatches: [] };
  throw new Error(`Puente inesperado: ${method}`);
};
