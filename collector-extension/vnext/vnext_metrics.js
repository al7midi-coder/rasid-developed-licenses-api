/* Rasid vNext — Metrics: counters, rolling rate, latency percentiles. */
(function(root){'use strict';
function createMetrics(now=()=>Date.now()){
  const m={requests:0,ok:0,retries:0,timeouts:0,http401:0,http429:0,http5xx:0,networkErrors:0,http4xx:0,renewals:0};
  const lat=[];const samples=[];
  return {
    counters:m,
    recordRequest(ms,outcome){m.requests++;lat.push(ms);if(lat.length>200)lat.shift();
      if(outcome==='ok')m.ok++;else if(outcome==='timeout')m.timeouts++;else if(outcome==='401')m.http401++;else if(outcome==='429')m.http429++;else if(outcome==='5xx')m.http5xx++;else if(outcome==='http4xx')m.http4xx++;else if(outcome==='network')m.networkErrors++;},
    retry(){m.retries++;},renewal(){m.renewals++;},
    progress(processed){const t=now();if(samples.length&&processed<samples[samples.length-1][1])samples.length=0;samples.push([t,processed]);while(samples.length>2&&t-samples[0][0]>30000)samples.shift();},
    rate(){if(samples.length<2)return 0;const [t0,p0]=samples[0],[t1,p1]=samples[samples.length-1];return t1>t0?(p1-p0)/((t1-t0)/1000):0;},
    p95(){if(!lat.length)return 0;const s=[...lat].sort((a,b)=>a-b);return s[Math.min(s.length-1,Math.floor(s.length*0.95))];},
    errorRate(){const n=m.requests||1;return (m.timeouts+m.http429+m.http5xx+m.networkErrors)/n;},
    snapshot(){return {...m,p95Ms:Math.round(this.p95()),recordsPerSec:Number(this.rate().toFixed(1))};}
  };
}
root.RasidVNext=Object.assign(root.RasidVNext||{},{createMetrics});
if(typeof module!=='undefined'&&module.exports)module.exports={createMetrics};
})(typeof globalThis!=='undefined'?globalThis:this);
