/** Show one student's application and the actions available for its current status. */
import {
  Loader2, Mail, FileText, ExternalLink, Download, X, MessageSquare, CheckCircle2,
} from 'lucide-react';
import { cn } from '../../lib/cn';
import CircularProgress from '../../components/CircularProgress';
import { type Applicant } from './types';
import { type RecruiterData } from './useRecruiterData';

type Props = RecruiterData['applicantActions'] & { applicant: Applicant };

export default function ApplicantRow({
  applicant,
  onDownload,
  onView,
  downloadingId,
  viewingId,
  onStatusChange,
  onOpenChat,
  statusLoadingId,
}: Props) {
  const name = `${applicant.student.firstName} ${applicant.student.lastName}`.trim() || applicant.student.user.email;
  const score = applicant.matchScore ?? 0;
  const isUpdatingStatus = statusLoadingId === applicant.id;

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:border-indigo-200 hover:shadow-sm transition-all duration-200">
      <div className="flex items-center gap-4">
        <div className="flex-shrink-0">
          <CircularProgress score={score} size={52} stroke={5} />
        </div>
        <div>
          <div className="flex items-center gap-2">
            <p className="font-bold text-slate-900 text-sm" style={{ fontFamily: 'Plus Jakarta Sans, Inter, sans-serif' }}>
              {name}
            </p>
            <span className={cn(
              'inline-block px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide',
              applicant.status === 'PENDING' ? 'bg-amber-50 text-amber-700 border border-amber-200'
              : applicant.status === 'SHORTLISTED' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
              : 'bg-red-50 text-red-700 border border-red-200'
            )}>
              {applicant.status}
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            {applicant.student.college} · <span className="font-semibold">{applicant.student.cgpa}</span> CGPA
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 flex-shrink-0">
        {/* Shortlist & Reject Buttons */}
        {onStatusChange && (
          <div className="flex items-center gap-1.5 mr-1 border-r border-slate-200 pr-2">
            {applicant.status !== 'SHORTLISTED' && (
              <button
                disabled={isUpdatingStatus}
                onClick={() => void onStatusChange(applicant.id, 'SHORTLISTED')}
                className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg shadow-sm shadow-emerald-600/20 transition-all flex items-center gap-1 disabled:opacity-50"
                title="Shortlist applicant & unlock live chat"
              >
                {isUpdatingStatus ? <Loader2 size={11} className="animate-spin" /> : <CheckCircle2 size={12} />}
                Shortlist
              </button>
            )}

            {applicant.status === 'SHORTLISTED' && onOpenChat && (
              <button
                onClick={() => onOpenChat(applicant.conversationId ?? undefined)}
                className="px-3 py-1.5 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white text-xs font-bold rounded-lg shadow-md shadow-indigo-600/30 transition-all flex items-center gap-1.5 animate-pulse"
                title="Direct 1-on-1 Live Chat"
              >
                <MessageSquare size={13} />
                Live Chat
              </button>
            )}

            {applicant.status !== 'REJECTED' && (
              <button
                disabled={isUpdatingStatus}
                onClick={() => void onStatusChange(applicant.id, 'REJECTED')}
                className="px-2 py-1.5 bg-slate-100 hover:bg-rose-50 text-slate-600 hover:text-rose-600 text-xs font-semibold rounded-lg border border-slate-200 hover:border-rose-200 transition-colors disabled:opacity-50"
                title="Reject candidate"
              >
                <X size={12} />
              </button>
            )}
          </div>
        )}

        {/* View & PDF Download Actions */}
        {applicant.student.resumeUrl ? (
          <>
            <button
              disabled={viewingId === applicant.id}
              onClick={() => void onView(applicant.student.resumeUrl!, applicant.id)}
              className="px-2.5 py-1.5 bg-indigo-50 text-indigo-600 hover:bg-indigo-100 text-xs font-semibold rounded-lg transition-colors flex items-center gap-1.5 border border-indigo-100 disabled:opacity-50"
            >
              {viewingId === applicant.id ? <Loader2 size={11} className="animate-spin" /> : <FileText size={11} />}
              {viewingId === applicant.id ? '...' : 'View'}
              {viewingId !== applicant.id && <ExternalLink size={9} />}
            </button>
            <button
              disabled={downloadingId === applicant.id}
              onClick={() => void onDownload(applicant.student.resumeUrl!, name, applicant.id)}
              className="px-2.5 py-1.5 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 text-xs font-semibold rounded-lg transition-colors flex items-center gap-1.5 border border-emerald-100 disabled:opacity-50"
            >
              {downloadingId === applicant.id ? <Loader2 size={11} className="animate-spin" /> : <Download size={11} />}
              {downloadingId === applicant.id ? '...' : 'PDF'}
            </button>
          </>
        ) : (
          <span className="px-2.5 py-1.5 bg-slate-100 text-slate-400 text-xs rounded-lg border border-slate-200">
            No Resume
          </span>
        )}

        <a
          href={`mailto:${applicant.student.user.email}`}
          className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors"
          title={applicant.student.user.email}
        >
          <Mail size={15} />
        </a>
      </div>
    </div>
  );
}
