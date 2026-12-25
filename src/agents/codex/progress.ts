const sensitive =
  /[`]|(?:[\w.-]+:\/\/)|凭据|令牌|密码|密钥|验证码|访问令牌|\b(?:secret|token|password|credential|api[ -]?key|authorization|bearer)\b/i;

// Return a public stage description. Never copy model text, identifiers or values into a receipt.
export function summarizeProgress(text: string) {
  if (sensitive.test(text)) return;
  if (
    /正在(?:检查|核对|确认)(?:记录中的)?(?:缺失字段|缺少的字段)|(?:checking|reviewing) (?:for )?missing fields/i.test(
      text,
    )
  )
    return '正在检查缺失字段。';
  if (
    /正在(?:检查|核对|校验)(?:[^。\n]{0,40})记录|(?:checking|reviewing|validating) (?:the )?records/i.test(
      text,
    )
  )
    return '正在核对记录。';
  if (
    /正在(?:读取|了解|分析)(?:[^。\n]{0,15})(?:请求|需求)|(?:reading|reviewing) (?:the |your )?request/i.test(
      text,
    )
  )
    return '正在核对本轮请求。';
  if (
    /正在(?:运行|执行|重跑)(?:[^。\n]{0,18})(?:测试|检查)|(?:running|rerunning) (?:the )?(?:tests|checks)/i.test(
      text,
    )
  )
    return '正在运行验证。';
  if (
    /正在(?:阅读|检查|排查|修改|更新)(?:[^。\n]{0,18})(?:代码|实现)|(?:reviewing|updating|checking) (?:the )?(?:code|implementation)/i.test(
      text,
    )
  )
    return '正在处理本轮代码。';
  if (
    /(?:正在|开始)(?:整理|撰写|准备)(?:[^。\n]{0,15})(?:结果|答复|回复)|(?:preparing|summarizing|drafting) (?:the |a )?(?:answer|response|results)/i.test(
      text,
    )
  )
    return '正在整理本轮结果。';
}
