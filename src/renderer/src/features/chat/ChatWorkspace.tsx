import type { ReactNode } from 'react'
import { DockLayout } from '../../DockLayout'
import './chat.css'

/** Layout shared by full chat, the reading sidebar and the task conversation. */
export default function ChatWorkspace({layout='full',navigation,children}:{layout?:'full'|'sidebar'|'task';navigation?:ReactNode;children:ReactNode}) {
  if(navigation&&layout==='full')return <DockLayout group="paper-chat" className="chat-workspace chat-workspace-full" paired>
    <div data-panel="history" data-label="会话列表" className="dock-history">{navigation}</div>
    <div data-panel="conversation" data-label="当前会话" className="chat-workspace-main">{children}</div>
  </DockLayout>
  return <section className={`chat-workspace chat-workspace-${layout}`} aria-label={layout==='sidebar'?'阅读助手':layout==='task'?'任务对话':'文献对话'}>
    {navigation}<div className="chat-workspace-main">{children}</div>
  </section>
}
