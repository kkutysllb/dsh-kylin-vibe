/** 自动预检面板展示顺序（0305 新文案复测后）：默认 mode 为 evidence（0307 三场景复验后拍板）；
 * 面板按 off → evidence（推荐）→ hint（轻量提示）列三档；off 可关闭，已保存设置优先。
 * 纯常量模块：可在无 DOM 的客户端契约测试中直接断言顺序。 */

import type { ProactiveModeView } from './protocol.ts'

export const PROACTIVE_MODE_ORDER: readonly ProactiveModeView[] = ['off', 'evidence', 'hint']
