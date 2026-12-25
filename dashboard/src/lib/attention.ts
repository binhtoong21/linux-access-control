import type { WorkstationFlag, WorkstationSummary } from '../api/types';
import { FLAG_LABELS } from './labels';
import { readiness, type ReadinessState } from './time';

export interface AttentionItem {
  key: string;
  tone: 'danger' | 'warn';
  label: string;
  /** What it means for the people using the machines, or what to do. */
  hint: string;
  workstations: WorkstationSummary[];
  /** Where these machines are dealt with; the machine page when undefined. */
  issues?: boolean;
}

const NOT_READY: ReadinessState[] = ['lease_expired', 'no_data', 'clock_invalid'];

const FLAG_HINTS: [WorkstationFlag, string, 'danger' | 'warn'][] = [
  ['overdue_session', 'Đã quá giờ mà máy chưa báo kết thúc phiên.', 'warn'],
  ['missing_profile', 'Có lịch cần tài khoản mà máy không có hoặc đang tắt: người theo lịch đó sẽ bị từ chối.', 'danger'],
  ['snapshot_build_failed', 'Máy chủ không tạo được dữ liệu mới cho máy, máy đang chạy dữ liệu cũ.', 'danger'],
  ['stuck_sync', 'Máy chưa nhận thay đổi mới nhất về lịch và thẻ.', 'danger'],
  ['apply_error', 'Máy từ chối dữ liệu máy chủ gửi.', 'danger'],
  ['security_alert', 'Máy đã gửi cảnh báo trong 7 ngày qua.', 'danger'],
  ['ingest_rejects', 'Có bản ghi nhật ký máy chủ không áp dụng được.', 'warn'],
];

/** Everything an admin has to act on, most urgent first. Disabled machines are out of service and never listed. */
export function attentionItems(workstations: WorkstationSummary[], now: number): AttentionItem[] {
  const active = workstations.filter((w) => w.status !== 'disabled');
  const items: AttentionItem[] = [
    {
      key: 'not_ready',
      tone: 'danger',
      label: 'Không nhận thẻ',
      hint: 'Máy từ chối mọi thẻ cho tới khi kết nối lại và nhận dữ liệu.',
      workstations: active.filter((w) => NOT_READY.includes(readiness(w, now))),
    },
    ...FLAG_HINTS.map(([flag, hint, tone]) => ({
      key: flag,
      tone,
      label: FLAG_LABELS[flag],
      hint,
      workstations: active.filter((w) => w.flags.includes(flag)),
      issues: flag === 'security_alert' || flag === 'ingest_rejects',
    })),
    {
      key: 'clock_skew',
      tone: 'warn',
      label: 'Lệch giờ',
      hint: 'Đồng hồ của máy lệch hơn một phút so với máy chủ, khung giờ sẽ áp dụng sớm hoặc muộn.',
      workstations: active.filter((w) => w.clock_skew_detected),
    },
  ];
  return items.filter((item) => item.workstations.length > 0);
}
