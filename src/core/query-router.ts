/** 查询模式自动路由（v0.2）：graphrag_query(mode=auto) 的确定性规则。
 *
 * 只解决「模型不该被迫在 local/global 之间做分类」这一件事：全局/主题/架构类
 * 问题走社区摘要（global）；带关系词、实现细节或两者混合的问题走实体+原文
 * 证据（local，零 LLM）；其余默认 local。纯函数、零宿主依赖，便于评测与单测。
 */

export type QueryRouteMode = 'local' | 'global'

export interface QueryRoute {
  readonly mode: QueryRouteMode
  readonly reason: 'global-cue' | 'relation-cue' | 'mixed-local' | 'default'
}

/** 全局综合/主题/架构类线索。 */
const GLOBAL_CUE = /(整体|全局|总体|全貌|概览|概况|架构|顶层设计|设计思路|设计取舍|设计理念|主要(?:主题|模块|内容|观点|结论|特点|问题)|核心(?:主题|观点|思想)|有哪些主题|主题是什么|知识体系|知识地图|综合(?:总结|分析|梳理)|总结|综述|overall|architecture|big[- ]picture|main themes?|high[- ]level|summar(?:y|ize)|overview|global)/i

/** 关系/多跳/实现细节类线索（优先于全局词：混合问题走 local 拿原文证据更稳）。 */
const RELATION_CUE = /(关系|关联|相关|协作|配合|调用|依赖|影响|引用|谁用|上下游|链路|路径|区别|对比|原理|机制|实现方式|怎么实现|如何实现|定义|作用|职责|为什么|如何工作|怎么工作|who calls|depends on|relationship|relation between|impact|trade[- ]?off|how does .* work)/i

export function routeQueryMode(question: string): QueryRoute {
  const q = typeof question === 'string' ? question : ''
  const globalHit = GLOBAL_CUE.test(q)
  const relationHit = RELATION_CUE.test(q)
  if (globalHit && relationHit) return { mode: 'local', reason: 'mixed-local' }
  if (globalHit) return { mode: 'global', reason: 'global-cue' }
  if (relationHit) return { mode: 'local', reason: 'relation-cue' }
  return { mode: 'local', reason: 'default' }
}
