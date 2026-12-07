import QRCode from 'qrcode';
import { enrollmentUrl } from './service.js';
export function merchantEnrollmentQr(baseUrl: string, slug: string) {
  return QRCode.toBuffer(enrollmentUrl(baseUrl, slug), {
    width: 1200,
    margin: 4,
    errorCorrectionLevel: 'M',
  });
}
