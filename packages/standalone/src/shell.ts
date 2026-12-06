/**
 * The standalone shell page: it frames the existing panel build (`/panel`) and
 * adds a chat view that talks to `/api/chat`. Keeping the shell in vanilla JS
 * means the Antigravity/DSH React app stays untouched (one UI tree, three hosts).
 */
export interface ShellOptions {
  title: string;
  toolCount: number;
  llm: { configured?: boolean; model?: string; hint?: string };
}

export function shellHtml(options: ShellOptions): string {
  const llmBadge = options.llm.configured
    ? `模型 ${options.llm.model ?? '?'}`
    : '未配置 LLM（设置 DEEPSEEK_API_KEY）';
  const disabled = options.llm.configured ? '' : 'disabled';
  const hint = options.llm.configured
    ? ''
    : `<div class="banner warn">${escapeHtml(options.llm.hint ?? '未找到 DEEPSEEK_API_KEY')} —— 面板仍可用，只是对话不可用。</div>`;

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(options.title)}</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
html,body{height:100%;margin:0}
body{font:14px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;background:#0f1115;color:#e6e6e6;display:flex;flex-direction:column}
header{display:flex;align-items:center;gap:14px;padding:8px 14px;background:#151922;border-bottom:1px solid #262b35;flex:0 0 auto}
header .brand{font-weight:600;font-size:14px}
.tabs{display:flex;gap:6px}
.tab{background:transparent;border:1px solid #2b313d;color:#b9bfca;border-radius:8px;padding:5px 14px;cursor:pointer;font-size:13px}
.tab.active{background:#2a6df4;border-color:#2a6df4;color:#fff}
header .right{margin-left:auto;display:flex;gap:12px;align-items:center;font-size:12px;color:#8a8f98}
main{flex:1 1 auto;min-height:0;position:relative}
iframe{display:block;width:100%;height:100%;border:0;background:#0b0e14}
#view-chat{display:none;height:100%;flex-direction:column}
#view-chat.active{display:flex}
#view-panel.active{display:block}
.banner{padding:6px 14px;font-size:12px;border-bottom:1px solid #262b35}
.banner.warn{background:#3a2a12;color:#fbbf24}
#chat-log{flex:1 1 auto;overflow:auto;padding:16px 18px;display:flex;flex-direction:column;gap:12px}
.msg{max-width:min(900px,92%);white-space:pre-wrap;word-break:break-word}
.msg.user{align-self:flex-end;background:#1d2a44;border:1px solid #2b3f66;border-radius:10px;padding:8px 12px}
.msg.assistant{align-self:flex-start;background:#171a21;border:1px solid #262b35;border-radius:10px;padding:10px 12px}
.msg .who{font-size:11px;color:#8a8f98;margin-bottom:4px}
.chip{display:inline-flex;gap:6px;align-items:center;align-self:flex-start;font-size:12px;background:#101820;border:1px solid #24405c;color:#8fb8e0;border-radius:999px;padding:3px 10px;max-width:92%}
.chip.result{background:#0e1a14;border-color:#1f4630;color:#7fd6a4}
.chip.fail{background:#1f1414;border-color:#4a2222;color:#f08a8a}
.chip .name{font-weight:600}
.chip .detail{color:#7f8a99;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:520px}
form{flex:0 0 auto;display:flex;gap:8px;padding:10px 14px;border-top:1px solid #262b35;background:#151922}
textarea{flex:1;min-height:44px;max-height:160px;resize:vertical;background:#0f1115;border:1px solid #2b313d;border-radius:8px;color:#e6e6e6;padding:9px 10px;font:inherit}
button.send{background:#2a6df4;color:#fff;border:0;border-radius:8px;padding:0 18px;font-size:13px;cursor:pointer}
button.send:disabled{background:#2b313d;color:#7f8a99;cursor:not-allowed}
#status{font-size:11px;color:#8a8f98;padding:0 14px 6px;background:#151922;min-height:18px}
code{background:#0f1115;padding:1px 5px;border-radius:4px}
</style></head>
<body>
<header>
  <span class="brand">PoE Copilot · standalone</span>
  <div class="tabs">
    <button class="tab" id="tab-panel">面板</button>
    <button class="tab" id="tab-chat">对话</button>
  </div>
  <div class="right"><span id="badge">${escapeHtml(llmBadge)}</span><span>${options.toolCount} tools</span></div>
</header>
${hint}
<main>
  <div id="view-panel"><iframe id="panel" src="/panel" title="PoE Copilot panel"></iframe></div>
  <div id="view-chat">
    <div id="chat-log"></div>
    <div id="status"></div>
    <form id="chat-form">
      <textarea id="chat-input" placeholder="问点什么：现在身家多少？帮我看下为什么抗性掉了？要不要换这件胸甲？" ${disabled}></textarea>
      <button class="send" id="send" type="submit" ${disabled}>发送</button>
    </form>
  </div>
</main>
<script>
var chatId=localStorage.getItem('poe-chat-id')||'';
var view=location.hash==='#chat'?'chat':'panel';
function $(id){return document.getElementById(id);}
function esc(t){return String(t==null?'':t).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
function show(which){
  view=which;
  $('tab-panel').className='tab'+(which==='panel'?' active':'');
  $('tab-chat').className='tab'+(which==='chat'?' active':'');
  $('view-panel').className=which==='panel'?'active':'';
  $('view-chat').className=which==='chat'?'active':'';
  location.hash=which==='chat'?'#chat':'#panel';
}
$('tab-panel').onclick=function(){show('panel');};
$('tab-chat').onclick=function(){show('chat');};
window.addEventListener('hashchange',function(){show(location.hash==='#chat'?'chat':'panel');});
function addMsg(who,text){
  var wrap=document.createElement('div');wrap.className='msg '+who;
  var head=document.createElement('div');head.className='who';head.textContent=who==='user'?'你':'助手';
  var body=document.createElement('div');body.textContent=text;
  wrap.appendChild(head);wrap.appendChild(body);$('chat-log').appendChild(wrap);
  $('chat-log').scrollTop=$('chat-log').scrollHeight;return body;
}
function addChip(cls,name,detail){
  var chip=document.createElement('div');chip.className='chip '+cls;
  var n=document.createElement('span');n.className='name';n.textContent=name;
  var d=document.createElement('span');d.className='detail';d.textContent=detail||'';
  chip.appendChild(n);chip.appendChild(d);$('chat-log').appendChild(chip);
  $('chat-log').scrollTop=$('chat-log').scrollHeight;return chip;
}
function setStatus(text){$('status').textContent=text||'';}
var busy=false;
function finish(){busy=false;$('send').disabled=false;$('chat-input').disabled=false;setStatus('');}
$('chat-form').onsubmit=function(e){
  e.preventDefault();
  var text=$('chat-input').value.trim();
  if(!text||busy)return;
  show('chat');addMsg('user',text);
  $('chat-input').value='';busy=true;$('send').disabled=true;setStatus('思考中…');
  var assistant=null;
  fetch('/api/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({chatId:chatId,text:text})})
   .then(function(res){
     if(!res.ok||!res.body){throw new Error('HTTP '+res.status);}
     var reader=res.body.getReader();var decoder=new TextDecoder();var buf='';
     function pump(){
       return reader.read().then(function(chunk){
         if(chunk.done)return;
         buf+=decoder.decode(chunk.value,{stream:true});
         var idx;
         while((idx=buf.indexOf('\\n\\n'))>=0){
           var raw=buf.slice(0,idx);buf=buf.slice(idx+2);
           var line=raw.replace(/^data:\\s*/,'');
           if(!line)continue;
           var ev;try{ev=JSON.parse(line);}catch(e){continue;}
           if(ev.type==='round'){setStatus('第 '+ev.round+' 轮 · 模型思考中…');}
           else if(ev.type==='tool'){addChip('',ev.name,(ev.input&&Object.keys(ev.input).length)?JSON.stringify(ev.input).slice(0,160):'(无参数)');setStatus('调用 '+ev.name+' …');}
           else if(ev.type==='tool_result'){addChip(ev.ok?'result':'fail','↳ '+ev.name,(ev.preview||'').slice(0,180).replace(/\\n/g,' '));setStatus('工具返回，模型中…');}
           else if(ev.type==='text'){if(!assistant)assistant=addMsg('assistant','');assistant.textContent+=ev.text;}
           else if(ev.type==='done'){if(!assistant)assistant=addMsg('assistant',ev.text||'(空)');if(ev.chatId){chatId=ev.chatId;localStorage.setItem('poe-chat-id',chatId);}finish();}
           else if(ev.type==='error'){addMsg('assistant','出错了：'+(ev.message||''));finish();}
         }
         return pump();
       });
     }
     return pump().then(finish).catch(function(err){addMsg('assistant','流读取失败：'+(err&&err.message?err.message:err));finish();});
   })
   .catch(function(err){addMsg('assistant','请求失败：'+(err&&err.message?err.message:err));finish();});
};
show(view);
</script>
</body></html>`;
}

function escapeHtml(text: string): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
