import type { Language } from '../i18n/index.js';
import { escapeHtml as e, page } from './html.js';

export function contactPage(lang: Language) {
  const ar = lang === 'ar';
  return page(
    ar ? 'تواصل معنا' : 'Contact',
    lang,
    `<article class="service-page"><h1>${ar ? 'تواصل معنا' : 'Contact'}</h1><h2>MindbridgeXR</h2><p>${ar ? 'Fidelity هي منصة ولاء التجار من MindbridgeXR. للاستفسارات المتعلقة بالمنصة، استخدم نموذج التواصل على موقع MindbridgeXR.' : 'Fidelity is a merchant loyalty platform by MindbridgeXR. For platform enquiries, use the contact form on the MindbridgeXR website.'}</p><p><a href="https://mindbridgexr.com/">${ar ? 'زيارة موقع MindbridgeXR للتواصل' : 'Visit MindbridgeXR to contact us'}</a></p><p>${ar ? 'للاستفسار عن مزايا العضوية أو الخصومات أو المشتريات، تواصل مع التاجر الظاهر على بطاقة الولاء أو صفحة التسجيل.' : 'For membership benefits, discounts, or purchases, contact the merchant shown on your loyalty card or enrollment page.'}</p></article>`,
  );
}

export function serviceDisclosure(lang: Language, merchant?: string) {
  const ar = lang === 'ar';
  const explanation = merchant
    ? ar
      ? `تستخدم ${e(merchant)} منصة Fidelity لإدارة بطاقات الولاء والتحقق من الهاتف. يوفر التاجر مزايا العضوية ويطبق الخصم.`
      : `${e(merchant)} uses Fidelity for loyalty cards and mobile verification. The merchant provides your membership benefits and applies your discount.`
    : ar
      ? 'Fidelity منصة لبطاقات الولاء لدى التجار المشاركين. تسجيل الدخول مخصص لحسابات التجار وموظفي المنصة.'
      : 'Fidelity provides loyalty cards for participating merchants. Staff sign-in is for merchant and platform staff accounts.';
  return `<aside class="service-disclosure" aria-label="${ar ? 'معلومات الخدمة' : 'Service information'}"><p>${explanation}</p><p><a href="/about?lang=${lang}">${ar ? 'عن خدمة Fidelity' : 'About Fidelity'}</a> · <a href="/privacy?lang=${lang}">${ar ? 'كيفية استخدام بياناتك' : 'How your data is used'}</a></p></aside>`;
}

export function servicePage(lang: Language, privacy = false) {
  const ar = lang === 'ar';
  const title = privacy
    ? ar
      ? 'كيفية استخدام بيانات الولاء'
      : 'How loyalty information is used'
    : ar
      ? 'Fidelity — بطاقات ولاء التجار'
      : 'Fidelity — merchant loyalty cards';
  const sections: [string, string][] = privacy
    ? ar
      ? [
          [
            'المعلومات المطلوبة وسبب طلبها',
            'نجمع اسمك ورقم هاتفك وبريدك الإلكتروني الاختياري عند طلب التسجيل. نستخدمها لإنشاء عضويتك أو استعادتها والتحقق من ملكيتك لرقم الهاتف.',
          ],
          [
            'التحقق عبر الرسائل',
            'تُرسل طلبات التحقق إلى Twilio Verify. أدخل فقط الرمز المرسل بعد طلبك الانضمام إلى التاجر المعروض. يجب اعتماد الرمز قبل إكمال التسجيل.',
          ],
          [
            'العضوية وبطاقة المحفظة',
            'نحتفظ بعضويتك ومشترياتك المؤهلة ومستواك وتقدمك لكل تاجر. تعرض البطاقة اسمك ومستواك وخصمك وتقدمك. يحتوي رمز QR على معرّف بطاقتك، ولا يحتوي على رقم الهاتف. حافظ على خصوصية رابط بطاقتك.',
          ],
          [
            'Apple Wallet',
            'بعد التحقق يمكنك اختيار إضافة بطاقة الولاء إلى Apple Wallet عندما يكون الإصدار متاحاً. اضغط «إضافة» في معاينة Apple لإكمال الإضافة. تُستخدم خدمة تحديث Apple لتحديث البطاقات المسجلة.',
          ],
          [
            'جلسة المتصفح',
            'نستخدم ملفات تعريف ارتباط لحماية النماذج والاحتفاظ بجلسة التحقق. تنتهي صلاحية التسجيل غير الموثق بعد 15 دقيقة. بعد اعتماد التحقق، يمكن للمتصفح نفسه استئناف الإعداد لمدة سبعة أيام. تُحفظ سجلات العضوية بصورة منفصلة.',
          ],
          [
            'الأسئلة والمساعدة',
            'تواصل مع التاجر المشارك بشأن مزايا عضويتك أو معلوماتها. يظهر اسم التاجر في صفحة التسجيل والبطاقة.',
          ],
        ]
      : [
          [
            'What is requested and why',
            'We collect your name, mobile number and optional email when you request enrollment. These details create or recover your merchant membership and verify ownership of the mobile number.',
          ],
          [
            'SMS verification',
            'Verification requests are sent to Twilio Verify. Only enter the code sent after you requested enrollment with the merchant shown on the page. The code must be approved before enrollment completes.',
          ],
          [
            'Membership and wallet card',
            'We keep your merchant-specific membership, qualifying purchase history, tier and progress. Your card displays your name, tier, discount and progress. Its QR contains your card identifier, not your mobile number. Keep your personal card link private.',
          ],
          [
            'Apple Wallet',
            "After verification, you can choose to add the loyalty card to Apple Wallet when issuance is available. Tap Add in Apple's pass preview to finish. Apple's update service refreshes registered passes.",
          ],
          [
            'Browser session',
            'Cookies protect forms and retain the verification session. Unverified enrollment expires after 15 minutes. After verification is approved, the same browser can resume setup for seven days. Membership records are retained separately.',
          ],
          [
            'Questions and assistance',
            "Contact the participating merchant about membership benefits or membership information. The merchant's name appears on enrollment and card pages.",
          ],
        ]
    : ar
      ? [
          [
            'للعملاء',
            'Fidelity منصة لبطاقات الولاء الرقمية للمقاهي والمطاعم والتجار المشاركين. افتح رابط التسجيل الخاص بالتاجر أو امسح رمز تسجيله للاطلاع على اسمه وبرنامجه المنشور. أدخل اسمك ورقم هاتفك، ثم تحقق منه عبر رسالة نصية لإنشاء عضويتك أو استعادتها.',
          ],
          [
            'بطاقة الولاء',
            'بعد التحقق يمكنك استخدام بطاقة الويب أو اختيار إضافة بطاقة الولاء إلى Apple Wallet عندما يكون الإصدار متاحاً. يطبق التاجر الخصم ويؤكد المشتريات المؤهلة. يظل التقدم خاصاً بكل تاجر.',
          ],
          [
            'للموظفين والتجار',
            'تسجيل الدخول مخصص للحسابات التي تمنحها المنصة للتجار وموظفيها لإدارة خدمة الولاء.',
          ],
          [
            'دور المنصة والتاجر',
            'توفر Fidelity تقنيات التسجيل والتحقق وبطاقات الولاء. يوفر التاجر برنامج العضوية والمزايا المعروضة على صفحته. تواصل مع التاجر بشأن عضويتك.',
          ],
        ]
      : [
          [
            'For customers',
            "Fidelity provides digital loyalty cards for participating cafés, restaurants and merchants. Open your merchant's enrollment link or scan its enrollment QR to see its name and published program. Enter your name and mobile number, then verify the number by SMS to create or recover your membership.",
          ],
          [
            'Your loyalty card',
            'After verification, use your web card or choose Add to Apple Wallet when issuance is available. The merchant applies your discount and confirms qualifying purchases. Progress stays separate for each merchant.',
          ],
          [
            'For staff and merchants',
            'Sign-in is for platform-issued staff and merchant accounts used to manage the loyalty service.',
          ],
          [
            'Platform and merchant roles',
            'Fidelity provides enrollment, verification and loyalty-card technology. The merchant provides the membership program and benefits shown on its page. Contact the merchant about your membership.',
          ],
        ];
  return page(
    title,
    lang,
    `<article class="service-page"><h1>${title}</h1>${sections.map(([heading, body]) => `<h2>${e(heading)}</h2><p>${e(body)}</p>`).join('')}<p><a href="/staff/login?lang=${lang}">${ar ? 'تسجيل دخول الموظفين والتجار' : 'Staff and merchant sign-in'}</a> · <a href="/${privacy ? 'about' : 'privacy'}?lang=${lang}">${privacy ? (ar ? 'عن خدمة Fidelity' : 'About Fidelity') : ar ? 'كيفية استخدام بياناتك' : 'How your data is used'}</a></p></article>`,
  );
}
