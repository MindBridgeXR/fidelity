import type { StaffIdentity } from '../auth/session.js';
import type { CardSettings } from '../cards/settings.js';
import type { designerPreview } from '../cards/preview.js';
import { cardThemes } from '../cards/themes.js';
import { messages, type Language } from '../i18n/index.js';
import { escapeHtml as e } from './html.js';
import { icon } from './icons.js';
import { workspacePage } from './workspace.js';
import { membershipCard } from './membership.js';

export interface DesignerState {
  settings: CardSettings;
  logoUrl: string | null;
  heroUrl?: string | null;
  cardCount: number;
}

export function designerPage(
  staff: StaffIdentity,
  lang: Language,
  state: DesignerState,
  preview: Awaited<ReturnType<typeof designerPreview>>,
  qrDataUrl: string,
  readOnly = false,
) {
  const t = {
    ...messages[lang],
    designerIntro:
      lang === 'ar'
        ? 'خصص العلامة التجارية ومظهر البطاقة. تُدار المستويات والخصومات من صفحة برنامج الولاء.'
        : staff.role === 'MASTER_ADMIN'
          ? 'Customize branding and card appearance. Manage tiers and discounts on the Loyalty programs page.'
          : 'Customize your branding and card appearance. Tier thresholds and discounts are managed by the platform.',
  };
  if (readOnly)
    return workspacePage(
      staff,
      lang,
      'design',
      `<h1>${t.cardDesigner}</h1><p>${t.managedServiceOnly}</p>${membershipCard({ ...preview, rank: preview.tier }, lang, { merchantName: preview.programName, customerName: t.designerSampleCustomer, tagline: preview.cardTagline, logoUrl: preview.logoUrl, artUrl: preview.stripUrl, qrDataUrl, theme: preview.theme })}`,
    );
  const config = e(
    JSON.stringify({
      ...state,
      lang,
      staffId: staff.id,
      restaurantId: staff.restaurantId,
      csrfToken: staff.csrfToken,
      themes: cardThemes,
      messages: t,
    }),
  );
  const steps = [
    t.designerBrandStep,
    t.designerThemeStep,
    t.designerLevelsStep,
    t.designerReviewStep,
  ];
  const themes = cardThemes
    .map(
      (theme) =>
        `<label class="theme-option"><input type="radio" name="cardTheme" value="${theme.id}" ${state.settings.cardTheme === theme.id ? 'checked' : ''}><span class="theme-tile"><img src="/assets/themes/${theme.id}.png" width="1125" height="432" alt=""><strong>${t[theme.nameKey]}</strong><small>${t[theme.descriptionKey]}</small><span class="theme-swatches" aria-hidden="true">${theme.palette.map((color) => `<i style="background:${color}"></i>`).join('')}</span></span></label>`,
    )
    .join('');
  const content = `<section id="card-designer" data-config="${config}">
    <div class="page-heading reveal"><div><div class="section-kicker">${t.designerKicker}</div><h1><span class="designer-desktop-title">${t.designerTitle}</span><span class="designer-mobile-title">${t.cardDesigner}</span></h1><p>${t.designerIntro}</p></div><span class="designer-save-state" id="design-state">${t.designerPublished}</span></div>
    <noscript><p class="form-error">${t.designerNoScript}</p></noscript>
    <nav class="wizard-steps" aria-label="${t.designerSteps}">${steps.map((step, i) => `<button type="button" data-step="${i}" ${i === 0 ? 'aria-current="step"' : ''}><span>${i + 1}</span><strong>${step}</strong>${i < 3 ? '<i aria-hidden="true"></i>' : ''}</button>`).join('')}</nav>
    <p id="designer-feedback" class="designer-feedback" role="status" hidden></p><button id="reload-design" type="button" class="subtle-button" hidden>${t.designerReload}</button>
    <div class="designer-layout"><form id="designer-form" class="designer-editor" novalidate>
      <section class="wizard-panel" data-panel="0"><div class="wizard-panel-heading"><span class="metric-icon mint">${icon('users')}</span><div><h2>${t.designerBrandTitle}</h2><p>${t.designerBrandIntro}</p></div></div>
        <label class="designer-field" for="program-name">${t.designerProgramName}<input id="program-name" maxlength="120" required value="${e(state.settings.programName)}"></label>
        <label class="designer-field" for="card-tagline">${t.designerTagline}<textarea id="card-tagline" maxlength="160" rows="2" placeholder="${t.designerTaglinePlaceholder}">${e(state.settings.cardTagline)}</textarea></label>
        <div class="designer-color-fields"><label class="designer-field" for="card-background">${lang === 'ar' ? 'خلفية البطاقة' : 'Card background'}<input id="card-background" type="color" value="${e(state.settings.cardBackgroundColor ?? '#F5F2EA')}"></label><label class="designer-field" for="card-accent">${lang === 'ar' ? 'لون التمييز' : 'Accent color'}<input id="card-accent" type="color" value="${e(state.settings.cardAccentColor ?? '#284638')}"></label></div>
        <div class="designer-hero-upload"><label class="designer-field" for="hero-file">${lang === 'ar' ? 'صورة بانر اختيارية' : 'Optional banner artwork'}<input id="hero-file" type="file" accept="image/png,image/jpeg,image/webp"></label><p class="designer-help">${lang === 'ar' ? 'صورة أفقية. PNG أو JPG أو WebP، حتى ٣ ميغابايت.' : 'Landscape artwork. PNG, JPG or WebP, up to 3 MB.'}</p><button id="remove-hero" type="button" class="text-button">${lang === 'ar' ? 'إزالة الصورة' : 'Remove artwork'}</button><p id="hero-feedback" role="status"></p></div>
        <div class="designer-label">${t.designerLogo}</div><div id="logo-dropzone" class="logo-dropzone"><div class="logo-upload-preview"><img id="uploaded-logo" src="${e(state.logoUrl ?? '/assets/wallet-logo.png')}" alt="${t.designerLogo}"></div><div><strong>${t.designerDropLogo}</strong><p>${t.designerLogoHelp}</p><input id="logo-file" type="file" accept="image/png,image/jpeg,image/webp" class="visually-hidden"><label class="subtle-button" for="logo-file">${icon('upload')}${t.designerChooseLogo}</label><button id="remove-logo" type="button" class="text-button">${t.designerRemoveLogo}</button></div></div><p id="logo-feedback" class="designer-help" role="status"></p>
      </section>
      <section class="wizard-panel" data-panel="1" hidden><div class="wizard-panel-heading"><span class="metric-icon violet">${icon('palette')}</span><div><h2>${t.designerThemeTitle}</h2><p>${t.designerThemeIntro}</p></div></div><div class="theme-grid">${themes}</div><p class="designer-help">${t.designerPaletteNote}</p>


      </section>
      <section class="wizard-panel" data-panel="3" hidden><div class="wizard-panel-heading"><span class="metric-icon mint">${icon('check')}</span><div><h2>${t.designerReviewTitle}</h2><p>${t.designerReviewIntro}</p></div></div><dl id="design-summary" class="design-summary"></dl><div class="review-levels" id="review-levels"></div><div class="publish-note">${icon('shield')}<p>${t.designerPublishNote}</p></div><p id="affected-cards" class="designer-help"></p></section>
      <footer class="wizard-actions"><button id="previous-step" type="button" class="subtle-button" disabled>${t.designerBack}</button><span id="step-caption"></span><button id="next-step" type="button" class="action-button">${t.designerNext}${icon('arrow')}</button><button id="publish-design" type="submit" class="action-button" hidden>${icon('check')}<span>${t.designerPublish}</span></button></footer>
    </form>
    <span id="preview-home-anchor" hidden></span><details id="designer-preview" class="designer-preview" open><summary><span><i></i>${t.designerLivePreview}</span><small>${t.designerPreviewToggle}</small></summary><div class="preview-inner"><div class="preview-controls"><label for="preview-level">${t.designerPreviewLevel}<select id="preview-level"></select></label><label for="preview-points">${t.designerPreviewPoints}<input id="preview-points" type="number" min="0" max="1000000" value="0"></label></div><input id="preview-slider" type="range" min="0" max="100" value="0" aria-label="${t.designerPreviewPoints}">
      ${membershipCard({ ...preview, rank: preview.tier }, lang, { merchantName: preview.programName, customerName: t.designerSampleCustomer, tagline: preview.cardTagline, logoUrl: preview.logoUrl, artUrl: preview.stripUrl, qrDataUrl, theme: preview.theme, preview: true })}
      <p id="preview-feedback" class="preview-caption" role="status">${t.designerPreviewOnly}</p><p class="designer-help">${t.designerWalletLayout}</p></div></details></div>
    <button id="open-card-preview" class="preview-launcher" type="button" aria-label="${t.designerOpenPreview}" aria-haspopup="dialog" aria-controls="card-preview-dialog" aria-expanded="false">${icon('eye')}<span>${t.designerPreviewButton}</span></button>
    <dialog id="card-preview-dialog" class="preview-dialog" aria-labelledby="preview-dialog-title"><div class="preview-modal-header"><h2 id="preview-dialog-title">${t.designerLivePreview}</h2><button id="close-card-preview" class="icon-button" type="button" aria-label="${t.designerClosePreview}" autofocus>${icon('remove')}</button></div><div id="preview-modal-content"></div></dialog>
  </section>`;
  return workspacePage(staff, lang, 'design', content, ['/assets/designer.js?v=15']);
}
