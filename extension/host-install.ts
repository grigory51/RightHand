import { browser } from './api.js'

declare const LOCAL_INSTALLER: string

const { homepage_url, version } = browser.runtime.getManifest()
export const localInstaller = !!LOCAL_INSTALLER
export const installerSource = `${homepage_url}/blob/v${version}/host/install.sh`
const installer = LOCAL_INSTALLER || `${homepage_url}/releases/download/v${version}/install.sh`
const protocol = LOCAL_INSTALLER ? 'file' : 'https'
const install = `curl -fsSL --proto '=${protocol}' '${installer.replaceAll("'", '%27')}' | sh -s --`
export const hostCommand = `${install} ${browser.runtime.id}`
export const hostUpdateCommand = `${install} --update`
