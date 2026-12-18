import { Resend } from 'resend';
import { saveProject, markReviewComplete, saveReview } from '../lib/store.js';
import { confirmationEmail } from '../lib/emails.js';

const resend = new Resend(process.env.RESEND_API_KEY);

function formatDate(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr + 'T12:00:00');
  return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}

function addDays(dateStr, days) {
  const d = new Date(dateStr + 'T12:00:00');
  d.setDate(d.getDate() + days);
  return d.toISOString().split('T')[0];
}

const MAX_REVIEW_SIZE = 200 * 1024;

function validId(id) {
  return typeof id === 'string' && id.length <= 100 && /^[a-zA-Z0-9_-]+$/.test(id);
}

// One function for the whole intake / post-event review pipeline (keeps the
// project under the Vercel Hobby 12-function limit):
//   POST /api/intake                         → submit a project intake
//   POST /api/intake?action=complete-review  → save a post-event review and
//                                              stop its reminder emails
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const action = (req.query && req.query.action) || 'submit';
  if (action === 'complete-review') return completeReview(req, res);
  if (action !== 'submit') return res.status(400).json({ error: 'Unknown action' });
  return submitIntake(req, res);
}

// ─── Post-event review submitted ─────────────────────────────────────────────
async function completeReview(req, res) {
  const { projectId, eventName, review } = req.body || {};

  const budgetId = typeof projectId === 'string' ? projectId.trim() : '';
  const name = typeof eventName === 'string' ? eventName.trim() : '';

  if (budgetId && !validId(budgetId)) {
    return res.status(400).json({ error: 'Invalid projectId' });
  }
  if (name.length > 300) {
    return res.status(400).json({ error: 'Invalid eventName' });
  }
  if (!budgetId && !name) {
    return res.status(400).json({ error: 'projectId or eventName is required' });
  }
  const hasReview = review && typeof review === 'object' && !Array.isArray(review);
  if (hasReview && JSON.stringify(review).length > MAX_REVIEW_SIZE) {
    return res.status(413).json({ error: 'Review is too large' });
  }

  try {
    let reviewId = null;
    if (hasReview) {
      reviewId = await saveReview({ budgetId, eventName: name, review });
    }
    const completed = await markReviewComplete({ budgetId, eventName: name });
    return res.status(200).json({ success: true, completed, reviewSaved: !!reviewId, reviewId });
  } catch (err) {
    console.error('Complete review error:', err);
    return res.status(500).json({ error: 'Failed to save review' });
  }
}

// ─── Project intake submitted ────────────────────────────────────────────────
async function submitIntake(req, res) {

  const {
    submitterName,
    submitterEmail,
    submitterRole,
    eventName,
    eventDate,
    clientName,
    venueName,
    venueCity,
    budgetId,
  } = req.body || {};

  // ─── Validate required fields ──────────────────────────────────────────────
  if (!submitterEmail || !eventName || !eventDate) {
    return res.status(400).json({ error: 'Missing required fields: submitterEmail, eventName, eventDate' });
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate) || isNaN(new Date(eventDate + 'T12:00:00'))) {
    return res.status(400).json({ error: 'eventDate must be YYYY-MM-DD' });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(submitterEmail)) {
    return res.status(400).json({ error: 'submitterEmail is not a valid email address' });
  }
  // Optional link to the budget project the intake form created
  const linkedBudgetId = validId(budgetId) ? budgetId : '';

  const deadline = addDays(eventDate, 7);
  const venue = [venueName, venueCity].filter(Boolean).join(', ');

  // ─── Save intake record ────────────────────────────────────────────────────
  const project = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    budgetId: linkedBudgetId,
    submitterName,
    submitterEmail,
    submitterRole,
    eventName,
    eventDate,
    deadline,
    clientName,
    venue,
    reviewComplete: false,
    reminders: {},
    createdAt: new Date().toISOString(),
  };

  try {
    await saveProject(project);
  } catch (err) {
    console.error('Save intake error:', err);
    return res.status(500).json({ error: 'Failed to save intake' });
  }

  // ─── Send confirmation email ───────────────────────────────────────────────
  const html = confirmationEmail({
    eventName,
    eventDate: formatDate(eventDate),
    deadline: formatDate(deadline),
    venue,
    submitterName,
    budgetId: linkedBudgetId,
  });

  const { error } = await resend.emails.send({
    from: `Nappy Boy Live <ops@${process.env.EMAIL_DOMAIN || 'nappyboylive.com'}>`,
    to: [submitterEmail],
    subject: `[NBL] Intake Confirmed — ${eventName} · Review due ${formatDate(deadline)}`,
    html,
  });

  if (error) {
    console.error('Resend error:', error);
    // Still return success — project is saved even if email fails
    return res.status(200).json({ success: true, projectId: project.id, emailSent: false });
  }

  return res.status(200).json({ success: true, projectId: project.id, emailSent: true });
}
