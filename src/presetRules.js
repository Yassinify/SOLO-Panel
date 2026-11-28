// Preset routing rules (the predefined rules of BPB-Worker-Panel) for the
// Clash (Mihomo) and sing-box subscription profiles. They are client-side
// routing, so the base64 URI list for Xray-family apps has nowhere to carry
// them and is not affected. Every preset is off until the admin enables it
// (Advanced options on the dashboard).
'use strict';

const { getConfigValue, setConfigValue } = require('./db');

// Remote rule-set sources. sing-box tags map to <base>/<tag>.srs (the same
// source BPB uses); Mihomo providers are plain-text lists or .mrs files.
const SINGBOX_RULE_SET_BASE = 'https://cdn.jsdelivr.net/gh/chocolate4u/Iran-sing-box-rules@rule-set';
const CHOCOLATE4U_CLASH_BASE = 'https://cdn.jsdelivr.net/gh/chocolate4u/Iran-clash-rules@release';
const METACUBEX_GEO_BASE = 'https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@meta/geo';
const ROSCOMVPN_GEOSITE_BASE = 'https://cdn.jsdelivr.net/gh/hydraponique/roscomvpn-geosite/release/mihomo';
const ROSCOMVPN_GEOIP_BASE = 'https://cdn.jsdelivr.net/gh/hydraponique/roscomvpn-geoip/release/mihomo';

// Mihomo rule providers by name. `behavior` and `format` follow each
// source's own docs. Only providers used by an enabled preset are emitted.
const MIHOMO_PROVIDERS = {
  ads: { behavior: 'domain', format: 'text', url: `${CHOCOLATE4U_CLASH_BASE}/category-ads-all.txt` },
  nsfw: { behavior: 'domain', format: 'text', url: `${CHOCOLATE4U_CLASH_BASE}/nsfw.txt` },
  malware: { behavior: 'domain', format: 'text', url: `${CHOCOLATE4U_CLASH_BASE}/malware.txt` },
  'malware-ip': { behavior: 'ipcidr', format: 'text', url: `${CHOCOLATE4U_CLASH_BASE}/malware-ip.txt` },
  phishing: { behavior: 'domain', format: 'text', url: `${CHOCOLATE4U_CLASH_BASE}/phishing.txt` },
  'phishing-ip': { behavior: 'ipcidr', format: 'text', url: `${CHOCOLATE4U_CLASH_BASE}/phishing-ip.txt` },
  cryptominers: { behavior: 'domain', format: 'text', url: `${CHOCOLATE4U_CLASH_BASE}/cryptominers.txt` },
  ir: { behavior: 'domain', format: 'text', url: `${CHOCOLATE4U_CLASH_BASE}/ir.txt` },
  'ir-ip': { behavior: 'ipcidr', format: 'text', url: `${CHOCOLATE4U_CLASH_BASE}/ircidr.txt` },
  cn: { behavior: 'domain', format: 'mrs', url: `${METACUBEX_GEO_BASE}/geosite/cn.mrs` },
  'cn-ip': { behavior: 'ipcidr', format: 'mrs', url: `${METACUBEX_GEO_BASE}/geoip/cn.mrs` },
  ru: { behavior: 'domain', format: 'mrs', url: `${ROSCOMVPN_GEOSITE_BASE}/category-ru.mrs` },
  // RoscomVPN's "direct" list covers Russian and Belarusian networks.
  'ru-ip': { behavior: 'ipcidr', format: 'mrs', url: `${ROSCOMVPN_GEOIP_BASE}/direct.mrs` },
};

const FILE_EXTENSIONS = { text: 'txt', mrs: 'mrs' };

// Private IPv4 ranges: RFC 1918, loopback and link-local.
const LAN_CIDRS = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '169.254.0.0/16'];

// Dashboard sections, in display order.
const PRESET_GROUPS = [
  { id: 'bypass', title: 'Preset rules: bypass' },
  { id: 'block', title: 'Preset rules: block' },
];

// All presets, in the order their rules are applied (first match wins):
// LAN first, then every block, then the regional bypasses. `action` is
// 'direct' or 'reject'. `singbox` holds rule-set tags and/or plain rule
// fields; `mihomo` holds provider names and/or rule templates where
// {policy} becomes DIRECT or REJECT.
const PRESET_RULES = [
  {
    id: 'bypass_lan', group: 'bypass', label: 'Bypass LAN', action: 'direct',
    singbox: { match: { ip_is_private: true } },
    mihomo: { rules: LAN_CIDRS.map((cidr) => `IP-CIDR,${cidr},{policy},no-resolve`) },
  },
  {
    id: 'block_ads', group: 'block', label: 'Block Ads', action: 'reject',
    singbox: { ruleSets: ['geosite-category-ads-all'] },
    mihomo: { providers: ['ads'] },
  },
  {
    // The "nsfw" lists hold porn and gambling sites.
    id: 'block_adult', group: 'block', label: 'Block Adult sites', action: 'reject',
    singbox: { ruleSets: ['geosite-nsfw'] },
    mihomo: { providers: ['nsfw'] },
  },
  {
    // Needs sniffing (done first in the sing-box profile) to see QUIC.
    id: 'block_quic', group: 'block', label: 'Block QUIC', action: 'reject',
    singbox: { match: { protocol: 'quic' } },
    mihomo: { rules: ['AND,((NETWORK,UDP),(DST-PORT,443)),{policy}'] },
  },
  {
    id: 'block_malware', group: 'block', label: 'Block Malware', action: 'reject',
    singbox: { ruleSets: ['geosite-malware', 'geoip-malware'] },
    mihomo: { providers: ['malware', 'malware-ip'] },
  },
  {
    id: 'block_phishing', group: 'block', label: 'Block Phishing', action: 'reject',
    singbox: { ruleSets: ['geosite-phishing', 'geoip-phishing'] },
    mihomo: { providers: ['phishing', 'phishing-ip'] },
  },
  {
    id: 'block_cryptominers', group: 'block', label: 'Block Cryptominers', action: 'reject',
    singbox: { ruleSets: ['geosite-cryptominers'] },
    mihomo: { providers: ['cryptominers'] },
  },
  {
    id: 'bypass_ir', group: 'bypass', label: 'Bypass Iran', action: 'direct',
    singbox: { ruleSets: ['geosite-ir', 'geoip-ir'] },
    mihomo: { providers: ['ir', 'ir-ip'] },
  },
  {
    id: 'bypass_cn', group: 'bypass', label: 'Bypass China', action: 'direct',
    singbox: { ruleSets: ['geosite-cn', 'geoip-cn'] },
    mihomo: { providers: ['cn', 'cn-ip'] },
  },
  {
    id: 'bypass_ru', group: 'bypass', label: 'Bypass Russia', action: 'direct',
    singbox: { ruleSets: ['geosite-category-ru', 'geoip-ru'] },
    mihomo: { providers: ['ru', 'ru-ip'] },
  },
];

function presetKey(id) {
  return `preset_${id}`;
}

// Enabled flag for every preset, keyed by id. A missing key means off.
function getPresetState() {
  const state = {};
  for (const preset of PRESET_RULES) {
    state[preset.id] = getConfigValue(presetKey(preset.id)) === '1';
  }
  return state;
}

// Persist a full new preset state. Unrecognized keys are ignored.
function setPresetState(newState) {
  for (const preset of PRESET_RULES) {
    setConfigValue(presetKey(preset.id), newState[preset.id] ? '1' : '0');
  }
}

// The enabled presets, in application order.
function getEnabledPresets(state = getPresetState()) {
  return PRESET_RULES.filter((preset) => state[preset.id]);
}

// sing-box routing for the given presets: route rules to insert after the
// sniff/hijack-dns rules, and the remote rule-sets those rules refer to.
function singboxRouting(presets) {
  const rules = [];
  const ruleSets = new Map();
  for (const preset of presets) {
    const tags = preset.singbox.ruleSets || [];
    const rule = { ...(preset.singbox.match || {}) };
    if (tags.length > 0) rule.rule_set = tags;
    if (preset.action === 'reject') {
      rule.action = 'reject';
    } else {
      rule.action = 'route';
      rule.outbound = 'direct';
    }
    rules.push(rule);

    for (const tag of tags) {
      ruleSets.set(tag, { type: 'remote', tag, format: 'binary', url: `${SINGBOX_RULE_SET_BASE}/${tag}.srs` });
    }
  }
  return { rules, ruleSets: [...ruleSets.values()] };
}

// Mihomo routing for the given presets: rule lines to put before the final
// MATCH rule, and the rule-providers they refer to. `downloadProxy` is the
// proxy group used to fetch the lists, so a blocked host can still be reached.
function mihomoRouting(presets, downloadProxy) {
  const rules = [];
  const providers = {};
  for (const preset of presets) {
    const policy = preset.action === 'reject' ? 'REJECT' : 'DIRECT';
    for (const template of preset.mihomo.rules || []) {
      rules.push(template.replace('{policy}', policy));
    }
    for (const name of preset.mihomo.providers || []) {
      const provider = MIHOMO_PROVIDERS[name];
      const providerName = `solo-${name}`;
      providers[providerName] = {
        type: 'http',
        behavior: provider.behavior,
        format: provider.format,
        url: provider.url,
        path: `./ruleset/${providerName}.${FILE_EXTENSIONS[provider.format]}`,
        interval: 86400,
        proxy: downloadProxy,
      };
      // IP lists must not trigger a DNS lookup for every domain.
      rules.push(`RULE-SET,${providerName},${policy}${provider.behavior === 'ipcidr' ? ',no-resolve' : ''}`);
    }
  }
  return { rules, providers };
}

module.exports = { PRESET_GROUPS, PRESET_RULES, getPresetState, setPresetState, getEnabledPresets, singboxRouting, mihomoRouting };
