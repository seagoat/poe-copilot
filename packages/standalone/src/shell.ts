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
#view-panel{display:none;height:100%}
#view-panel.active{display:block}
#view-history{display:none;height:100%;overflow:auto;padding:16px 18px}
#view-history.active{display:block}
.h-card{background:#171a21;border:1px solid #262b35;border-radius:10px;padding:12px 14px;margin-bottom:14px}
.h-card h3{margin:0 0 8px;font-size:13px;font-weight:600;color:#cfd6e3}
.h-row{display:flex;gap:14px;flex-wrap:wrap}
.h-chart{flex:1 1 320px;min-width:280px}
.h-chart svg{width:100%;height:150px;display:block}
.h-legend{font-size:11px;color:#8a8f98;margin-top:4px}
table.h-table{width:100%;border-collapse:collapse;font-size:12px}
table.h-table th,table.h-table td{padding:5px 8px;border-bottom:1px solid #222833;text-align:left;white-space:nowrap}
table.h-table th{color:#8a8f98;font-weight:500}
table.h-table td.num{text-align:right;font-variant-numeric:tabular-nums}
.delta-up{color:#7fd6a4}.delta-down{color:#f08a8a}.muted{color:#8a8f98}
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
    <button class="tab" id="tab-history">历史</button>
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
  <div id="view-history"><div id="history-body" class="muted">加载中…</div></div>
</main>
<script>
var chatId=localStorage.getItem('poe-chat-id')||'';
var PATH_VIEW={'/':'panel','/chat':'chat','/history':'history','/panel':'panel'};
var VIEW_PATH={panel:'/',chat:'/chat',history:'/history'};
var view=PATH_VIEW[location.pathname]||'panel';
var historyLoaded=false;
function $(id){return document.getElementById(id);}
function esc(t){return String(t==null?'':t).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
function show(which,push){
  view=which;
  $('tab-panel').className='tab'+(which==='panel'?' active':'');
  $('tab-chat').className='tab'+(which==='chat'?' active':'');
  $('tab-history').className='tab'+(which==='history'?' active':'');
  $('view-panel').className=which==='panel'?'active':'';
  $('view-chat').className=which==='chat'?'active':'';
  $('view-history').className=which==='history'?'active':'';
  var target=VIEW_PATH[which]||'/';
  if(push!==false&&location.pathname!==target){history.pushState({view:which},'',target);}
  if(which==='history')loadHistory();
}
$('tab-panel').onclick=function(){show('panel',true);};
$('tab-chat').onclick=function(){show('chat',true);};
$('tab-history').onclick=function(){show('history',true);};
window.addEventListener('popstate',function(){
  show(PATH_VIEW[location.pathname]||'panel',false);
});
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
function mkMultiChart(series,title,unit){
  var all=[];
  series.forEach(function(s){s.points.forEach(function(p){all.push(p.value);});});
  var W=640,H=150,ml=40,mr=12,mt=12,mb=22;
  if(all.length<2){
    return '<div class="h-chart"><h3>'+esc(title)+'</h3><div class="muted">数据不足</div></div>';
  }
  var min=Math.min.apply(null,all),max=Math.max.apply(null,all);
  if(min===max){min=min-1;max=max+1;}
  var iw=W-ml-mr,ih=H-mt-mb;
  function y(v){return mt+ih-((v-min)/(max-min))*ih;}
  var lines=series.map(function(s){
    if(s.points.length<2)return '';
    var poly=s.points.map(function(p,i){return (ml+(iw*i/(s.points.length-1)))+','+y(p.value);}).join(' ');
    return '<polyline points="'+poly+'" fill="none" stroke="'+s.color+'" stroke-width="2"/>';
  }).join('');
  var legend=series.map(function(s){
    return '<span style="margin-right:10px;color:'+s.color+'">● '+esc(s.label)
      +(s.points.length?' '+fmtNum(s.points[s.points.length-1].value)+(unit||''):'')+'</span>';
  }).join('');
  var yLabels='<text x="'+(ml-6)+'" y="'+(y(max)+4)+'" text-anchor="end" font-size="10" fill="#7f8a99">'+fmtNum(max)+'</text>'
    +'<text x="'+(ml-6)+'" y="'+(y(min)+4)+'" text-anchor="end" font-size="10" fill="#7f8a99">'+fmtNum(min)+'</text>';
  var first=null,last=null;
  series.forEach(function(s){
    if(s.points.length){ if(!first)first=s.points[0]; last=s.points[s.points.length-1]; }
  });
  return '<div class="h-chart"><h3>'+esc(title)+'</h3>'
    +'<svg viewBox="0 0 '+W+' '+H+'" preserveAspectRatio="none">'
    +'<line x1="'+ml+'" y1="'+(mt+ih)+'" x2="'+(W-mr)+'" y2="'+(mt+ih)+'" stroke="#2b313d" stroke-width="1"/>'
    +yLabels+lines+'</svg>'
    +'<div class="h-legend">'+legend+'</div></div>';
}
function fmtNum(v){if(v==null)return '—';return Number(v).toLocaleString('en-US');}
function shortTime(t){
  if(!t)return '?';
  var s=String(t);
  return s.length>=16?s.slice(5,16).replace('T',' '):s;
}
// One self-scaled sparkline: points = [{time, value}] (nulls dropped by caller).
function mkChart(points,color,label,unit){
  var W=640,H=150,ml=40,mr=12,mt=12,mb=22;
  if(points.length<2){return '<div class="h-chart"><h3>'+esc(label)+'</h3><div class="muted">数据不足（需要至少两个含该维度的快照）</div></div>';}
  var vals=points.map(function(p){return p.value;});
  var min=Math.min.apply(null,vals),max=Math.max.apply(null,vals);
  if(min===max){min=min-1;max=max+1;}
  var iw=W-ml-mr,ih=H-mt-mb;
  function x(i){return ml+(iw*i/(points.length-1));}
  function y(v){return mt+ih-((v-min)/(max-min))*ih;}
  var poly=points.map(function(p,i){return x(i)+','+y(p.value);}).join(' ');
  var dots=points.map(function(p,i){
    return '<circle cx="'+x(i)+'" cy="'+y(p.value)+'" r="2.6" fill="'+color+'"><title>'+esc(shortTime(p.time))+': '+fmtNum(p.value)+(unit||'')+'</title></circle>';
  }).join('');
  var yLabels='<text x="'+(ml-6)+'" y="'+(y(max)+4)+'" text-anchor="end" font-size="10" fill="#7f8a99">'+fmtNum(max)+'</text>'
    +'<text x="'+(ml-6)+'" y="'+(y(min)+4)+'" text-anchor="end" font-size="10" fill="#7f8a99">'+fmtNum(min)+'</text>';
  var xLabels='<text x="'+ml+'" y="'+(H-6)+'" font-size="10" fill="#7f8a99">'+esc(shortTime(points[0].time))+'</text>'
    +'<text x="'+(W-mr)+'" y="'+(H-6)+'" text-anchor="end" font-size="10" fill="#7f8a99">'+esc(shortTime(points[points.length-1].time))+'</text>';
  var grid='<line x1="'+ml+'" y1="'+(mt+ih)+'" x2="'+(W-mr)+'" y2="'+(mt+ih)+'" stroke="#2b313d" stroke-width="1"/>';
  return '<div class="h-chart"><h3>'+esc(label)+'</h3>'
    +'<svg viewBox="0 0 '+W+' '+H+'" preserveAspectRatio="none">'+grid+yLabels
    +'<polyline points="'+poly+'" fill="none" stroke="'+color+'" stroke-width="2"/>'+dots+xLabels+'</svg>'
    +'<div class="h-legend">'+esc(shortTime(points[0].time))+' → '+esc(shortTime(points[points.length-1].time))+' · '+points.length+' 个数据点</div></div>';
}
function renderHistory(data){
  var body=$('history-body');
  if(!data||!data.ok||!data.timeline||!Array.isArray(data.timeline.snapshots)){
    body.innerHTML='<div class="h-card">拿不到历史数据：'+esc((data&&data.error)||'未知错误')+'</div>';return;
  }
  var rows=data.timeline.snapshots;              // newest first
  var asc=rows.slice().reverse();                // oldest first for charts
  var div=asc.filter(function(r){return r.divine!=null;}).map(function(r){return {time:r.time,value:r.divine};});
  var cha=asc.filter(function(r){return r.chaos!=null;}).map(function(r){return {time:r.time,value:r.chaos};});
  var nod=asc.filter(function(r){return r.passiveNodes!=null;}).map(function(r){return {time:r.time,value:r.passiveNodes};});
  var gem=asc.filter(function(r){return r.gems!=null;}).map(function(r){return {time:r.time,value:r.gems};});
  function mp(pick){
    var out=[];
    asc.forEach(function(r){
      if(!r.metrics)return;
      var v=pick(r.metrics);
      if(v==null)return;
      out.push({time:r.time,value:Number(v)});
    });
    return out;
  }
  var dpsPts=mp(function(m){return m.dps;});
  var ehpPts=mp(function(m){return m.ehp;});
  var physPts=mp(function(m){return m.physMaxHit;});
  var hpPts=mp(function(m){return (Number(m.life)||0)+(Number(m.energyShield)||0);});
  var resSeries=[
    {label:'火',color:'#f08a8a',points:mp(function(m){return m.fireRes;})},
    {label:'冰',color:'#8fb8e0',points:mp(function(m){return m.coldRes;})},
    {label:'雷',color:'#f2c46d',points:mp(function(m){return m.lightRes;})},
    {label:'混',color:'#c39bf0',points:mp(function(m){return m.chaosRes;})}
  ];
  var cachedCount=asc.filter(function(r){return r.metrics;}).length;
  var html='';
  html+='<div class="h-card"><h3>'+esc(data.characterName||'角色')+' · 共 '+rows.length+' 个快照</h3>';
  html+='<div class="muted">数据来自 warehouse（character-mcp）；D/C 只统计非绑定，未抓仓库的快照没有该点。</div>';
  html+='<div class="h-row">'
    +mkChart(div,'#7fd6a4','非绑定神圣石 (D)','D')
    +mkChart(cha,'#f2c46d','非绑定混沌石 (C)','C')
    +'</div><div class="h-row">'
    +mkChart(nod,'#8fb8e0','天赋点数')
    +mkChart(gem,'#c39bf0','身上宝石数')
    +'</div></div>';
  html+='<div class="h-card"><h3>PoB 实算（缓存）</h3>'
    +'<div class="muted">'+(cachedCount>0
      ? esc(cachedCount+' 个快照有缓存样本；每次 sync_pob_calc 自动落库')
      : '还没有缓存样本 —— 跑一次 PoB 实算就会开始记录')+'</div>'
    +'<div class="h-row">'+mkChart(dpsPts,'#7fd6a4','召唤 DPS')+mkChart(ehpPts,'#8fb8e0','总 EHP')+'</div>'
    +'<div class="h-row">'+mkChart(physPts,'#f2c46d','物理一击线')+mkChart(hpPts,'#e08fb8','生命+护盾')+'</div>'
    +'<div class="h-row">'+mkMultiChart(resSeries,'三抗 / 混沌抗（面板值 %）','%')+'</div></div>';
  // snapshot table
  html+='<div class="h-card"><h3>快照明细</h3><table class="h-table"><thead><tr>'
    +'<th>时间</th><th>Lv</th><th>天赋</th><th>宝石</th><th>D</th><th>C</th><th>DPS</th><th>EHP</th><th>与上一快照的变化</th></tr></thead><tbody>';
  rows.forEach(function(r){
    var d=r.delta||{};
    var bits=[];
    if(d.gearSlots&&d.gearSlots.length)bits.push('装备 '+d.gearSlots.join('/'));
    if(d.nodes)bits.push('天赋 '+(d.nodes>0?'+':'')+d.nodes);
    if(d.gems)bits.push('宝石 '+(d.gems>0?'+':'')+d.gems);
    if(d.divine)bits.push('D '+(d.divine>0?'+':'')+d.divine);
    if(d.chaos)bits.push('C '+(d.chaos>0?'+':'')+d.chaos);
    html+='<tr><td>'+esc(shortTime(r.time))+'</td><td class="num">'+esc(r.level==null?'—':r.level)+'</td>'
      +'<td class="num">'+esc(r.passiveNodes==null?'—':r.passiveNodes)+'</td>'
      +'<td class="num">'+esc(r.gems==null?'—':r.gems)+'</td>'
      +'<td class="num">'+fmtNum(r.divine)+'</td><td class="num">'+fmtNum(r.chaos)+'</td>'
      +'<td class="num">'+fmtNum(r.metrics?r.metrics.dps:null)+'</td><td class="num">'+fmtNum(r.metrics?r.metrics.ehp:null)+'</td>'
      +'<td>'+esc(bits.length?bits.join('，'):'—')+'</td></tr>';
  });
  html+='</tbody></table></div>';
  // latest diff
  if(data.diff&&data.diff.text){
    html+='<div class="h-card"><h3>最近一次变化（'+esc(data.diff.from||'?')+' → '+esc(data.diff.to||'?')+'）</h3>'
      +'<pre style="margin:0;white-space:pre-wrap;font:12px/1.6 ui-monospace,Consolas,monospace;color:#cfd6e3">'
      +esc(data.diff.text)+'</pre></div>';
  }
  body.innerHTML=html;
}
function loadHistory(){
  var body=$('history-body');
  body.innerHTML='<div class="muted">加载历史数据…</div>';
  fetch('/api/history?limit=30',{cache:'no-store'})
   .then(function(r){return r.json();})
   .then(function(data){historyLoaded=true;renderHistory(data);})
   .catch(function(err){body.innerHTML='<div class="h-card">加载失败：'+esc(err&&err.message?err.message:err)+'</div>';});
}
$('tab-history') && ($('tab-history').onclick=function(){show('history',true);});
show(view,false);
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
