import tokensCss from './tokens.css'
import dshAliasBridgeCss from './dsh-alias-bridge.css'
import typographyCss from './typography.css'
import motionCss from './motion.css'
import controlsCss from './controls.css'
import orbCss from '../orb/orb.css'
import shellCss from '../shell/shell.css'
import centerStreamCss from '../shell/center-stream.css'
import richUiCss from '../rich-ui/rich-ui.css'
import quoteCss from '../shell/quote.css'
import branchSpineRailCss from '../shell/branch-spine-rail.css'
import scrollIndexRulerCss from '../shell/scroll-index-ruler.css'
import composerCss from '../shell/composer.css'
import charterEditorCss from '../shell/charter-editor.css'
import directoryPickerCss from '../shell/directory-picker.css'
import rightPanelCss from '../shell/right-panel.css'
import ideWorkbenchCss from '../shell/ide-workbench.css'
import idePreviewCss from '../shell/ide-preview.css'
import sessionBranchCardCss from '../shell/session-branch-card.css'
import connectorDockCss from '../shell/connector-dock.css'
import identityStageCss from '../shell/identity-stage.css'
import liquidPeerStageCss from '../shell/liquid-peer-stage.css'
import identityOverlaysCss from '../shell/identity-overlays.css'
import centerBranchCss from '../shell/center-branch.css'
import queueStripCss from '../shell/queue-strip.css'
import roomDeliveryCss from '../shell/room-delivery.css'
import actionRequiredCss from '../shell/action-required.css'
import onboardingCss from '../onboarding/onboarding.css'
import railCss from '../rail/rail.css'
import railHeroCss from '../rail/rail-hero.css'
import railOverlaysCss from '../rail/rail-overlays.css'
import profileCss from '../profile/profile.css'
import profileUsageCss from '../profile/profile-usage.css'
import profileMemoryCss from '../profile/profile-memory.css'
import memoryEngineCardCss from '../profile/memory-engine-card.css'
import profileConnectionsCss from '../profile/profile-connections.css'
import accountAuthCss from '../profile/account-auth.css'
import lifecycleCss from '../lifecycle/lifecycle.css'
import importCss from '../import/import.css'
import galleryCss from '../preview/gallery.css'

const FONT_LINK_ID = 'exodus-offline-fonts-link'
const STYLE_ELEMENT_ID = 'exodus-mint-mist-theme'

let installed = false

export function installTheme(): void {
  if (typeof document === 'undefined' || installed) return
  installed = true

  document.documentElement.style.colorScheme = 'light'
  document.documentElement.dataset.exodusTheme = 'mint-mist'

  if (!document.getElementById(FONT_LINK_ID)) {
    const link = document.createElement('link')
    link.id = FONT_LINK_ID
    link.rel = 'stylesheet'
    link.href = './exodus/fonts/fonts.css'
    document.head.appendChild(link)
  }

  const combined = [
    tokensCss,
    dshAliasBridgeCss,
    typographyCss,
    motionCss,
    controlsCss,
    orbCss,
    shellCss,
    centerStreamCss,
    richUiCss,
    quoteCss,
    branchSpineRailCss,
    scrollIndexRulerCss,
    composerCss,
    charterEditorCss,
    directoryPickerCss,
    rightPanelCss,
    ideWorkbenchCss,
    idePreviewCss,
    sessionBranchCardCss,
    connectorDockCss,
    identityStageCss,
    liquidPeerStageCss,
    identityOverlaysCss,
    centerBranchCss,
    queueStripCss,
    roomDeliveryCss,
    actionRequiredCss,
    onboardingCss,
    railCss,
    railHeroCss,
    railOverlaysCss,
    profileCss,
    profileUsageCss,
    profileMemoryCss,
    memoryEngineCardCss,
    profileConnectionsCss,
    accountAuthCss,
    lifecycleCss,
    importCss,
    galleryCss,
  ].join('\n\n')

  if ('adoptedStyleSheets' in document && typeof CSSStyleSheet !== 'undefined') {
    try {
      const sheet = new CSSStyleSheet()
      sheet.replaceSync(combined)
      if (!document.adoptedStyleSheets.includes(sheet)) {
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
      }
      return
    } catch {
      // Fallback to <style> element below if adoptedStyleSheets is restricted.
    }
  }

  if (!document.getElementById(STYLE_ELEMENT_ID)) {
    const style = document.createElement('style')
    style.id = STYLE_ELEMENT_ID
    style.textContent = combined
    document.head.appendChild(style)
  }
}
