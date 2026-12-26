import React from 'react';
import type { SystemHealth } from '../api/types';
import { formatDateTime } from '../lib/time';
import { Notice } from './ui';

/** Problems of the server itself, and what they mean for the machines. */
export function SystemNotices({ health, unreachable }: { health?: SystemHealth; unreachable: boolean }) {
  if (unreachable) {
    return <Notice tone="danger">Máy chủ hoặc cơ sở dữ liệu không trả lời. Các máy vẫn nhận thẻ theo dữ liệu đã có.</Notice>;
  }
  if (!health) return null;
  return (
    <>
      {health.mqtt === 'down' && (
        <Notice tone="danger" title="Máy chủ mất kết nối với broker">
          Các máy sẽ lần lượt hiện Offline dù vẫn đang chạy, và chưa nhận được thay đổi mới. Máy vẫn nhận thẻ theo dữ liệu đã có. Kiểm tra dịch
          vụ <code className="font-mono text-xs">mosquitto</code> trên máy chủ.
        </Notice>
      )}
      {health.warnings.includes('crl_expiring') && (
        <Notice tone="warn" title="Danh sách thu hồi chứng chỉ sắp hết hạn">
          Hạn {formatDateTime(health.crl_next_update)}. Quá hạn thì broker từ chối mọi máy. Khởi động lại dịch vụ{' '}
          <code className="font-mono text-xs">nfc-server</code> để tạo lại.
        </Notice>
      )}
    </>
  );
}
