// Injected before parsing: keep one launch timeline across the front-door redirect.
(() => {
  if (location.protocol !== "http:" || location.hostname !== "127.0.0.1" || window.top !== window) return;
  const install = () => {
    const root = document.documentElement;
    root.dataset.host = "desktop";
    if (window.colophonLaunchEnabled === false) return;
    let started = Date.now();
    try {
      if (sessionStorage.getItem("colophon:launch-complete") === "1") return;
      started = Number(sessionStorage.getItem("colophon:launch-start")) || started;
      sessionStorage.setItem("colophon:launch-start", String(started));
    } catch {}
    const speed=3;
    const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
    root.dataset.colophonLoading = "";
    const style = document.createElement("style");
    style.textContent = `html[data-colophon-loading] body { visibility:hidden !important; }
      #colophon-launch { visibility:visible !important; }`;
    root.append(style);
    const cover=document.createElement('div');
    cover.id='colophon-launch';
    const shadow=cover.attachShadow({mode:'open'});
    shadow.innerHTML=`<style>
      :host{position:fixed;inset:0;z-index:2147483647;background:#173d32;color:#c6e3d5;display:grid;place-items:center;overflow:hidden}
      .art{position:relative;display:block;width:100vw;height:100vh;overflow:visible}
      .status{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
      .message{position:absolute;top:65%;left:50%;transform:translateX(-50%);text-align:center;font:14px/1.6 system-ui;max-width:80vw}
      button{font:inherit;color:inherit;background:transparent;border:1px solid currentColor;border-radius:4px;padding:7px 15px;cursor:pointer}
      button:focus-visible{outline:2px solid currentColor;outline-offset:4px}
      .loading{display:inline-block;width:14px;height:14px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:loading-spin 1s linear infinite}
      @keyframes loading-spin{to{transform:rotate(1turn)}}
      @media(prefers-reduced-motion:reduce){.loading{animation:none}}
      [hidden]{display:none}
    </style><svg class="art" aria-hidden="true"></svg><span class="status" role="status">Opening your record…</span><div class="message" hidden><p role="status"></p><button type="button">Try again</button></div>`;
    root.append(cover);
    const svg=shadow.querySelector('svg'),width=innerWidth,height=innerHeight;
    svg.setAttribute('viewBox',`0 0 ${width} ${height}`);
    const ns = 'http://www.w3.org/2000/svg';
    const node = (name, attrs, parent) => {
      const el = document.createElementNS(ns, name);
      for(const [key,value] of Object.entries(attrs)) el.setAttribute(key,String(value));
      parent.append(el); return el;
    };
    let seed=1829;
    const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
    const strokes=[];
    const drifting=new Set();
    let lastProgress=Date.now(),driftTimer;
    // Native animations keep waiting pieces alive. Only their pace needs occasional updates;
    // after easing down to a crawl, no timer runs until real progress arrives again.
    const paceDrift=()=>{
      clearTimeout(driftTimer);
      const rate=.2+.8*Math.exp(-(Date.now()-lastProgress)/1400);
      for(const motion of drifting)motion.updatePlaybackRate(rate);
      if(drifting.size&&rate>.201)driftTimer=setTimeout(paceDrift,200);
    };
    function stroke(shape, transform, central=false){
      const group=node('g',{transform,'data-central':central},svg);
      const ink=node('path',{d:shape,fill:'currentColor'},group);
      group.style.display='none';
      strokes.push({group,ink,central});
    }
    // Use the approved drawing itself: fitting the frame preserves its considered spacing.
    const artwork=window.colophonArtwork;
    const artScale=Math.max(width/artwork.width,height/artwork.height);
    const artX=(width-artwork.width*artScale)/2,artY=(height-artwork.height*artScale)/2;
    const logoScale=.46*artScale;
    // These are the exact two logo silhouettes, drawn as part of the same scattering.
    stroke('M313 75C324 68 334 75 345 89C358 106 365 123 352 136C275 204 203 284 178 351C163 387 169 408 158 411C143 415 125 396 120 377C95 310 155 203 220 140C257 104 294 83 313 75Z',`translate(${width/2-256*logoScale} ${height/2-243*logoScale}) scale(${logoScale})`,true);
    stroke('M199 382C229 369 329 344 377 344C393 344 403 356 394 365C351 383 262 403 211 407C191 411 183 392 199 382Z',`translate(${width/2-256*logoScale} ${height/2-243*logoScale}) scale(${logoScale})`,true);
    for(const shape of reduced?[]:artwork.paths)
      stroke(shape,`translate(${artX} ${artY}) scale(${artScale})`);
    function groupedMarks(marks){
      const pieces=marks.map(s=>{
        const box=s.ink.getBoundingClientRect(),x=box.x+box.width/2,y=box.y+box.height/2;
        return {s,box,x,y,distance:Math.hypot(x-width/2,y-height/2)};
      }).sort((a,b)=>b.distance-a.distance);
      // Clear neighbouring pieces with one gesture; save the closest three for the reveal.
      const last=pieces.splice(-3),gestures=[];
      while(pieces.length){
        const seed=pieces.shift(),group=[seed],count=gestures.length%2?3:2;
        pieces.sort((a,b)=>Math.hypot(a.x-seed.x,a.y-seed.y)-Math.hypot(b.x-seed.x,b.y-seed.y));
        group.push(...pieces.splice(0,count-1));gestures.push(group);
        pieces.sort((a,b)=>b.distance-a.distance);
      }
      gestures.push(last);
      return gestures;
    }
    async function movePieces(marks){
      const gestures=groupedMarks(marks);
      const smooth=t=>{t=Math.max(0,Math.min(1,t));return t*t*(3-2*t);};
      await Promise.all(gestures.map(async(group,i)=>{
        const idle=node('g',{'data-drift':'true'},svg);
        for(const {s} of group)idle.append(s.group);
        const driftAngle=random()*Math.PI*2,distance=18+random()*14;
        const motion=idle.animate([
          {transform:'translate(0px,0px)'},
          {transform:`translate(${Math.cos(driftAngle)*distance}px,${Math.sin(driftAngle)*distance}px)`}
        ],{duration:1800+random()*1000,iterations:Infinity,direction:'alternate',easing:'ease-in-out'});
        drifting.add(motion);
        await waitForStage(Math.floor(i/(gestures.length-1)*7));
        const drift=getComputedStyle(idle).transform;
        drifting.delete(motion);motion.cancel();
        if(loadFailed){idle.remove();return;}
        const final=i===gestures.length-1;
        const x=group.reduce((sum,p)=>sum+p.x,0)/group.length;
        const y=group.reduce((sum,p)=>sum+p.y,0)/group.length;
        const angle=Math.atan2(y-height/2,x-width/2)+(random()-.5)*.2;
        const ux=Math.cos(angle),uy=Math.sin(angle),hand=random()<.5?-1:1;
        const choice=random(),gesture=final||choice<.62?'slide':choice<.83?'turn':'flick';
        const start=gestureStarts[i]??Math.max(Date.now(),nextGestureAt);
        nextGestureAt=Math.max(nextGestureAt,start+([50,75,145,55,100,65][i%6]+random()*25)/speed);
        gestureStarts[i]=start;
        try{sessionStorage.setItem('colophon:launch-gestures',JSON.stringify(gestureStarts));}catch{}
        let contact=0;
        await Promise.all(group.map(async({s,box,x,y},j)=>{
          const kind=j&&!final?'follow':gesture;
          const edgeX=ux>0?(width-x)/ux:-x/ux,edgeY=uy>0?(height-y)/uy:-y/uy;
          const travel=Math.max(150,Math.min(edgeX,edgeY)+Math.hypot(box.width,box.height)+80);
          const weight=Math.min(130,Math.hypot(box.width,box.height)*.5);
          const duration=((final?1200:kind==='flick'?620:kind==='turn'?1100:kind==='follow'?850:1000)+weight+random()*100)/speed;
          const bend=hand*(kind==='turn'?40+random()*25:kind==='flick'?20+random()*20:8+random()*20);
          const turn=hand*(kind==='turn'?10+random()*5:kind==='flick'?6+random()*4:1+random()*3);
          const easing=kind==='flick'?'cubic-bezier(.62,0,.72,1)':kind==='turn'?'cubic-bezier(.35,0,.32,1)':kind==='follow'?'cubic-bezier(.45,0,.24,1)':'cubic-bezier(.4,0,.25,1)';
          if(j)contact+=(final?125:70)+random()*65;
          const pieceDelay=contact/speed;
          // Translation and rotation have separate timing, like pressure applied off-centre.
          const piece=node('g',{'data-piece':'true','data-gesture':kind},svg);
          const carried=node('g',{},piece);
          carried.style.transform=drift;carried.append(s.group);
          if(!idle.children.length)idle.remove();
          piece.style.transformBox='fill-box';piece.style.transformOrigin='center';
          const frames=Array.from({length:41},(_,k)=>{
            const t=k/40;
            const move=kind==='turn'?Math.max(0,(t-.12)/.88):t;
            const rotation=kind==='turn'?smooth(t/.55):smooth((t-(kind==='follow'?.35:.2))/(kind==='follow'?.65:.8));
            const side=4*move*(1-move)*bend;
            return {offset:t,transform:`translate(${ux*travel*move-uy*side}px,${uy*travel*move+ux*side}px) rotate(${turn*rotation}deg)`};
          });
          const animation=piece.animate(frames,{duration,delay:pieceDelay,easing,fill:'forwards'});
          animation.currentTime=Date.now()-start;
          await animation.finished.catch(()=>{});piece.remove();animation.cancel();
        }));
      }));
    }

    for(const s of strokes)s.group.style.display='';
    let finishing=false,loadFailed=false,resolveReady,loadStage=0,nextGestureAt=started+280/speed;
    let gestureStarts=[];
    try{
      const savedStage=Number(sessionStorage.getItem('colophon:launch-stage'));
      if(Number.isInteger(savedStage)&&savedStage>=0&&savedStage<=7)loadStage=savedStage;
      const saved=JSON.parse(sessionStorage.getItem('colophon:launch-gestures')||'[]');
      if(Array.isArray(saved))gestureStarts=saved.map(t=>typeof t==='number'&&Number.isFinite(t)?t:undefined);
    }catch{}
    const waiters=[];
    const waitForStage=stage=>stage<=loadStage?Promise.resolve():new Promise(resolve=>waiters.push({stage,resolve}));
    const stageNames={library:1,selected:2,fetching:3,received:4,replayed:5,mounted:6,ready:7};
    const stageWords=['Opening Colophon…','Finding your records…','Opening your last record…',
      'Loading your record…','Preparing its history…','Laying out your record…','Restoring your reading…','Your record is ready.'];
    const progress=event=>{
      const stage=stageNames[event.detail?.stage];
      if(loadFailed||!Number.isInteger(stage)||stage<loadStage)return;
      loadStage=stage;
      lastProgress=Date.now();paceDrift();
      shadow.querySelector('.status').textContent=stageWords[stage];
      try{sessionStorage.setItem('colophon:launch-stage',String(stage));}catch{}
      const released=waiters.filter(waiter=>waiter.stage<=stage);
      for(const waiter of released){waiters.splice(waiters.indexOf(waiter),1);waiter.resolve();}
    };
    const documentReady=new Promise(resolve=>{resolveReady=resolve;});
    const message=shadow.querySelector('.message');
    const showMessage=text=>{message.hidden=false;message.querySelector('p').textContent=text;};
    const slow=setTimeout(()=>{
      message.hidden=false;
      message.querySelector('p').innerHTML='<span class="loading" role="status" aria-label="Opening your record"></span>';
    },15000);
    const ready=()=>{
      if(loadFailed)return;
      clearTimeout(slow);message.hidden=true;progress({detail:{stage:'ready'}});resolveReady();
      clearTimeout(driftTimer);
    };
    const failed=event=>{
      loadFailed=true;clearTimeout(slow);
      clearTimeout(driftTimer);
      root.dataset.colophonLoading='';
      for(const waiter of waiters.splice(0))waiter.resolve();
      for(const s of strokes)if(!s.central)s.group.style.display='none';
      for(const el of [cover,svg])for(const animation of el.getAnimations())animation.cancel();
      for(const piece of svg.querySelectorAll('[data-piece]')){
        for(const animation of piece.getAnimations())animation.cancel();
        piece.remove();
      }
      showMessage(event.detail?.message||'Your record could not be opened.');
    };
    shadow.querySelector('button').onclick=()=>{
      try{for(const key of ['start','stage','gestures'])sessionStorage.removeItem('colophon:launch-'+key);}catch{}
      location.reload();
    };
    window.addEventListener('colophon:load-progress',progress);
    window.addEventListener('colophon:ready',ready);
    window.addEventListener('colophon:load-error',failed);
    const clearing=reduced?Promise.resolve():movePieces(strokes.filter(s=>!s.central));
    if(!reduced)paceDrift();
    const finish=async()=>{
      await Promise.all([clearing,documentReady]);
      if(finishing||loadFailed)return;
      finishing=true;
      if(!reduced)await svg.animate([{opacity:1},{opacity:1}],{duration:180/speed}).finished.catch(()=>{});
      if(loadFailed)return;
      // The mounted document can paint underneath before the cover becomes transparent.
      delete root.dataset.colophonLoading;
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      if(loadFailed)return;
      const revealDuration=reduced?180/speed:450;
      const animations=[cover.animate([{opacity:1},{opacity:0}],{
        duration:revealDuration,easing:'cubic-bezier(.4,0,.6,1)',fill:'forwards'
      })];
      if(!reduced)animations.push(svg.animate([{transform:'scale(1)'},{transform:'scale(1.65)'}],{
        duration:revealDuration,easing:'cubic-bezier(.7,0,1,1)',fill:'forwards'
      }));
      await Promise.all(animations.map(a=>a.finished.catch(()=>{})));
      if(loadFailed)return;
      try{sessionStorage.setItem('colophon:launch-complete','1');for(const key of ['start','stage','gestures'])sessionStorage.removeItem('colophon:launch-'+key);}catch{}
      cover.remove();style.remove();
      window.removeEventListener('colophon:load-progress',progress);
      window.removeEventListener('colophon:ready',ready);
      window.removeEventListener('colophon:load-error',failed);
    };
    void finish();
  };
  if(document.documentElement)install();else{
    const observer=new MutationObserver(()=>{
      if(!document.documentElement)return;
      observer.disconnect();install();
    });
    observer.observe(document,{childList:true});
  }
})();
