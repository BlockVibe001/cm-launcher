'use strict';

const fs = require('fs');
const path = require('path');

/**
 * 配置化日志解析：只做「正则匹配 -> 字段映射」，不做业务判断。
 * 规则文件里的 pattern 必须用真实日志样本校准，不能凭印象写。
 */
class LogParser {
  constructor(rules = []) {
    this.rules = rules
      .filter((r) => r && r.pattern)
      .map((r) => {
        try {
          return Object.assign({}, r, { regex: new RegExp(r.pattern, r.flags || '') });
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  }

  static fromFile(file) {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      return new LogParser(Array.isArray(data.rules) ? data.rules : []);
    } catch {
      return new LogParser([]);
    }
  }

  /** @returns {{stage?:string, virtualIp?:string, errorCode?:string, rule:string}|null} */
  parse(line) {
    if (typeof line !== 'string' || !line) return null;
    for (const rule of this.rules) {
      const m = rule.regex.exec(line);
      if (!m) continue;
      const out = { rule: rule.name || '' };
      if (rule.stage) out.stage = rule.stage;
      if (rule.errorCode) out.errorCode = rule.errorCode;
      const idx = Number(rule.captureGroup || 1);
      if (rule.capture && m[idx]) out[rule.capture] = m[idx];
      return out;
    }
    return null;
  }
}

function defaultRulesPath() {
  return path.join(__dirname, 'log-rules.json');
}

function createDefaultParser() {
  return LogParser.fromFile(defaultRulesPath());
}

module.exports = { LogParser, createDefaultParser, defaultRulesPath };
