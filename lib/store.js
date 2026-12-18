import { getServiceClient } from './supabase.js';

// Intake records that drive the post-event review reminder emails.
// Table: intake_reviews (see supabase-setup.sql, section 5).
const TABLE = 'intake_reviews';
// Submitted post-event review answers (section 6).
const REVIEWS_TABLE = 'post_event_reviews';

function toProject(row) {
  return {
    id: row.id,
    budgetId: row.budget_id || '',
    submitterName: row.submitter_name || '',
    submitterEmail: row.submitter_email,
    submitterRole: row.submitter_role || '',
    eventName: row.event_name,
    eventDate: row.event_date,
    deadline: row.deadline,
    clientName: row.client_name || '',
    venue: row.venue || '',
    reviewComplete: !!row.review_complete,
    reviewCompletedAt: row.review_completed_at || null,
    reminders: row.reminders || {},
    createdAt: row.created_at,
  };
}

export async function getAllProjects() {
  const supabase = getServiceClient();
  const { data, error } = await supabase
    .from(TABLE)
    .select('*')
    .order('created_at', { ascending: true });
  if (error) throw error;
  return (data || []).map(toProject);
}

// Only the records the reminder cron still has to act on.
export async function getPendingProjects() {
  const supabase = getServiceClient();
  const { data, error } = await supabase
    .from(TABLE)
    .select('*')
    .eq('review_complete', false)
    .order('created_at', { ascending: true });
  if (error) throw error;
  return (data || []).map(toProject);
}

export async function saveProject(project) {
  const supabase = getServiceClient();
  const { error } = await supabase.from(TABLE).insert({
    id: project.id,
    budget_id: project.budgetId || null,
    submitter_name: project.submitterName || '',
    submitter_email: project.submitterEmail,
    submitter_role: project.submitterRole || '',
    event_name: project.eventName,
    event_date: project.eventDate,
    deadline: project.deadline,
    client_name: project.clientName || '',
    venue: project.venue || '',
    review_complete: false,
    reminders: {},
    created_at: project.createdAt,
  });
  if (error) throw error;
  return project;
}

export async function markReminderSent(projectId, reminderType) {
  const supabase = getServiceClient();
  const { data, error } = await supabase
    .from(TABLE)
    .select('reminders')
    .eq('id', projectId)
    .single();
  if (error) throw error;

  const reminders = { ...(data.reminders || {}), [reminderType]: new Date().toISOString() };
  const { error: updateError } = await supabase
    .from(TABLE)
    .update({ reminders })
    .eq('id', projectId);
  if (updateError) throw updateError;
}

// Marks the intake record(s) for a submitted post-event review as complete so
// reminders stop. Matches on the linked budget project id when there is one,
// otherwise on the event name (exact, ignoring case). Returns how many
// records were closed.
export async function markReviewComplete({ budgetId, eventName }) {
  const supabase = getServiceClient();
  const patch = { review_complete: true, review_completed_at: new Date().toISOString() };

  if (budgetId) {
    const { data, error } = await supabase
      .from(TABLE)
      .update(patch)
      .eq('budget_id', budgetId)
      .eq('review_complete', false)
      .select('id');
    if (error) throw error;
    if (data && data.length) return data.length;
  }

  const wanted = (eventName || '').trim().toLowerCase();
  if (wanted) {
    // Compare names here rather than with a LIKE filter, so characters such
    // as % _ * in an event name can never act as wildcards.
    const { data: pending, error } = await supabase
      .from(TABLE)
      .select('id, event_name')
      .eq('review_complete', false);
    if (error) throw error;

    const ids = (pending || [])
      .filter(r => (r.event_name || '').trim().toLowerCase() === wanted)
      .map(r => r.id);
    for (const id of ids) {
      const { error: updateError } = await supabase.from(TABLE).update(patch).eq('id', id);
      if (updateError) throw updateError;
    }
    return ids.length;
  }

  return 0;
}

// Stores the answers of a submitted post-event review. Returns the new row id.
export async function saveReview({ budgetId, eventName, review }) {
  const supabase = getServiceClient();
  const id = `rev_${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const { error } = await supabase.from(REVIEWS_TABLE).insert({
    id,
    budget_id: budgetId || null,
    event_name: eventName || '',
    reviewer_name: typeof review.reviewerName === 'string' ? review.reviewerName.slice(0, 200) : '',
    data: review,
  });
  if (error) throw error;
  return id;
}
