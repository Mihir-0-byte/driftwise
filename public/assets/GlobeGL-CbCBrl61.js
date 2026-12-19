import{pr as e}from"./index-CeRTX0KV.js";var t=e({prewarmGlobeShader:()=>s}),n=`#version 300 es
  in vec2 aPos;
  out vec2 vNdc;
  void main() { vNdc = aPos; gl_Position = vec4(aPos, 0.0, 1.0); }
`,r=`#version 300 es
  precision highp float;
  in vec2 vNdc;
  uniform sampler2D uDay;
  uniform sampler2D uNight;
  uniform mat3 uRot;      // globe orientation (local → view)
  uniform vec3 uSun;      // direction to the sun, view space
  uniform float uAspect;
  uniform float uTanHalf;
  uniform float uDist;    // camera distance from the globe's centre
  uniform vec2 uShift;    // where the globe sits on screen (world units)
  uniform float uTime;
  uniform float uReady;   // fades the textures in once loaded
  out vec4 outColor;

  float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }

  vec3 stars(vec3 rd) {
    // directions → a grid on a cube-ish projection; one star per cell, most cells empty
    vec2 p = vec2(atan(rd.x, -rd.z), rd.y) * vec2(140.0, 140.0);
    vec2 c = floor(p), f = fract(p) - 0.5;
    float h = hash(c);
    if (h < 0.93) return vec3(0.0);
    vec2 o = vec2(hash(c + 7.1), hash(c + 3.7)) - 0.5;
    float d = length(f - o * 0.7);
    float tw = 0.75 + 0.25 * sin(uTime * (1.0 + h * 3.0) + h * 40.0);
    float b = smoothstep(0.09, 0.0, d) * (h - 0.93) * 14.0 * tw;
    return mix(vec3(0.75, 0.82, 1.0), vec3(1.0, 0.9, 0.78), hash(c + 1.3)) * b;
  }

  void main() {
    vec3 ro = vec3(-uShift.x, -uShift.y, uDist);
    vec3 rd = normalize(vec3(vNdc.x * uAspect * uTanHalf, vNdc.y * uTanHalf, -1.0));
    float b = dot(ro, rd);
    float c = dot(ro, ro) - 1.0;
    float disc = b * b - c;
    vec3 sun = normalize(uSun);
    vec3 col = vec3(0.0);
    float hit = 0.0;
    vec3 airCol = vec3(0.28, 0.52, 1.0);

    // closest the ray comes to the centre: drives the glow of air around the limb
    float tc = -b;
    vec3 pc = ro + rd * tc;
    float dc = length(pc);

    if (disc > 0.0) {
      hit = 1.0;
      float t = -b - sqrt(disc);
      vec3 p = ro + rd * t;
      vec3 n = normalize(p);
      vec3 l = transpose(uRot) * n;                       // back into the globe's own frame
      float lat = asin(clamp(l.y, -1.0, 1.0));
      float lng = atan(l.x, l.z);
      vec2 uv = vec2(lng / 6.2831853 + 0.5, 0.5 - lat / 3.1415927);

      vec3 day = texture(uDay, uv).rgb;
      vec3 night = texture(uNight, uv).rgb;
      float dl = dot(n, sun);
      float lit = smoothstep(-0.08, 0.25, dl);
      // daylight: the Blue Marble, sunlit, with a glint off the sea
      vec3 dayCol = day * (0.15 + 1.25 * max(dl, 0.0));
      float sea = smoothstep(0.02, 0.12, day.b - day.r);
      vec3 h = normalize(sun - rd);
      dayCol += vec3(1.0, 0.92, 0.8) * pow(max(dot(n, h), 0.0), 60.0) * sea * 0.9 * step(0.0, dl);
      // night: city lights glow warm, the land faintly moonlit
      vec3 lights = pow(night, vec3(1.3)) * vec3(1.6, 1.28, 0.85) * 2.1;
      vec3 nightCol = lights + night * vec3(0.1, 0.13, 0.22);
      col = mix(nightCol, dayCol, lit) * uReady;
      // a warm line where day turns to night
      col += vec3(1.0, 0.45, 0.15) * exp(-abs(dl - 0.02) * 26.0) * 0.18 * uReady;
      // air seen edge-on: a blue rim, brighter toward the sun
      float fres = pow(1.0 - max(dot(n, -rd), 0.0), 3.0);
      col += airCol * fres * (0.25 + 1.4 * smoothstep(-0.3, 0.6, dl));
    } else {
      col = stars(rd);
    }

    // glow of the atmosphere beyond the edge
    if (tc > 0.0) {
      float g = exp(-max(dc - 1.0, 0.0) * 38.0) * step(0.999, dc);
      float side = smoothstep(-0.4, 0.7, dot(normalize(pc), sun));
      col += airCol * g * (0.18 + 1.2 * side);
      // the sun breaking over the limb: a bright point with a soft haze and streak
      float s = max(dot(rd, sun), 0.0);
      float flare = pow(s, 2200.0) * 6.0 + pow(s, 260.0) * 0.6 + pow(s, 40.0) * 0.12;
      float behind = smoothstep(0.995, 1.03, dc);            // only where the globe isn't in the way
      col += vec3(1.0, 0.93, 0.82) * flare * behind;
      col += vec3(1.0, 0.85, 0.65) * exp(-abs(dc - 1.0) * 60.0) * pow(s, 18.0) * 1.6;
    }

    // gentle filmic curve
    col = 1.0 - exp(-col * 1.15);
    col += (hash(gl_FragCoord.xy + fract(uTime) * 61.0) - 0.5) * 0.012;
    // transparent around the globe, so it can sit on any dark background
    outColor = vec4(col, hit > 0.5 ? 1.0 : clamp(max(col.r, max(col.g, col.b)), 0.0, 1.0));
  }
`;function i(e){let t=-e.lng*Math.PI/180,n=e.lat*Math.PI/180,r=Math.cos(t),i=Math.sin(t),a=Math.cos(n),o=Math.sin(n);return[[r,0,i],[o*i,a,-o*r],[-a*i,o,a*r]]}var a={dist:4.3,fov:.62};function o(e,t){let i=e.getContext(`webgl2`,{antialias:!1,alpha:!0,premultipliedAlpha:!0,powerPreference:`high-performance`});if(!i)return null;let o=(e,t)=>{let n=i.createShader(e);if(i.shaderSource(n,t),i.compileShader(n),!i.getShaderParameter(n,i.COMPILE_STATUS))throw Error(i.getShaderInfoLog(n)??`shader`);return n},s=i.createProgram();i.attachShader(s,o(i.VERTEX_SHADER,n)),i.attachShader(s,o(i.FRAGMENT_SHADER,r)),i.linkProgram(s),i.useProgram(s);let c=i.createVertexArray();i.bindVertexArray(c);let l=i.createBuffer();i.bindBuffer(i.ARRAY_BUFFER,l),i.bufferData(i.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),i.STATIC_DRAW);let u=i.getAttribLocation(s,`aPos`);i.enableVertexAttribArray(u),i.vertexAttribPointer(u,2,i.FLOAT,!1,0,0);let d=Object.fromEntries([`uDay`,`uNight`,`uRot`,`uSun`,`uAspect`,`uTanHalf`,`uDist`,`uShift`,`uTime`,`uReady`].map(e=>[e,i.getUniformLocation(s,e)])),f=e=>{let t=i.createTexture();return i.activeTexture(i.TEXTURE0+e),i.bindTexture(i.TEXTURE_2D,t),i.texImage2D(i.TEXTURE_2D,0,i.RGBA,1,1,0,i.RGBA,i.UNSIGNED_BYTE,new Uint8Array([0,0,0,255])),t},p=[f(0),f(1)],m=i.getExtension(`EXT_texture_filter_anisotropic`);function h(e,t){i.activeTexture(i.TEXTURE0+e),i.bindTexture(i.TEXTURE_2D,p[e]),i.texImage2D(i.TEXTURE_2D,0,i.RGBA,i.RGBA,i.UNSIGNED_BYTE,t),i.generateMipmap(i.TEXTURE_2D),i.texParameteri(i.TEXTURE_2D,i.TEXTURE_MIN_FILTER,i.LINEAR_MIPMAP_LINEAR),i.texParameteri(i.TEXTURE_2D,i.TEXTURE_MAG_FILTER,i.LINEAR),i.texParameteri(i.TEXTURE_2D,i.TEXTURE_WRAP_S,i.REPEAT),i.texParameteri(i.TEXTURE_2D,i.TEXTURE_WRAP_T,i.CLAMP_TO_EDGE),m&&i.texParameterf(i.TEXTURE_2D,m.TEXTURE_MAX_ANISOTROPY_EXT,Math.min(8,i.getParameter(m.MAX_TEXTURE_MAX_ANISOTROPY_EXT)))}i.uniform1i(d.uDay,0),i.uniform1i(d.uNight,1);let g=Math.max(1,Math.min(devicePixelRatio||1,t)),_=0,v=0,y={cssW:1,cssH:1},b=a.dist;function x(t){b=t.dist??a.dist;let n=e.clientWidth,r=e.clientHeight;y.cssW=n,y.cssH=r;let o=Math.round(n*g),s=Math.round(r*g);(o!==_||s!==v)&&(_=e.width=o,v=e.height=s,i.viewport(0,0,_,v));let c=t.rot;i.uniformMatrix3fv(d.uRot,!1,[c[0][0],c[1][0],c[2][0],c[0][1],c[1][1],c[2][1],c[0][2],c[1][2],c[2][2]]),i.uniform3fv(d.uSun,t.sun),i.uniform1f(d.uAspect,n/Math.max(1,r)),i.uniform1f(d.uTanHalf,Math.tan(a.fov/2)),i.uniform1f(d.uDist,b),i.uniform2fv(d.uShift,t.shift),i.uniform1f(d.uTime,t.time),i.uniform1f(d.uReady,t.ready),i.drawArrays(i.TRIANGLES,0,3)}function S(e,t,n,r,i=1){let o=n*Math.PI/180,s=r*Math.PI/180,c=[Math.cos(o)*Math.sin(s),Math.sin(o),Math.cos(o)*Math.cos(s)],l=e.map(e=>(e[0]*c[0]+e[1]*c[1]+e[2]*c[2])*i),u=l[0]+t[0],d=l[1]+t[1],f=l[2],p=b-f,m=Math.tan(a.fov/2),h=y.cssW/Math.max(1,y.cssH),g=u/p/(m*h),_=d/p/m,v=-t[0],x=-t[1],S=v-u+t[0],C=x-d+t[1],w=b-f,T=(l[0]*S+l[1]*C+l[2]*w)/Math.hypot(S,C,w);return{x:(g*.5+.5)*y.cssW,y:(.5-_*.5)*y.cssH,facing:T}}return{render:x,project:S,setTexture:h,setQuality(e){g=Math.max(1,Math.min(Math.max(1,Math.min(devicePixelRatio||1,t)),g+e*.125))},destroy(){p.forEach(e=>i.deleteTexture(e)),i.deleteBuffer(l),i.deleteProgram(s),i.getExtension(`WEBGL_lose_context`)?.loseContext()}}}function s(){return new Promise(e=>{let t=document.createElement(`canvas`);t.width=t.height=2;let i=t.getContext(`webgl2`,{antialias:!1,alpha:!0,premultipliedAlpha:!0,powerPreference:`high-performance`});if(!i)return e();let a=i.getExtension(`KHR_parallel_shader_compile`),o=(e,t)=>{let n=i.createShader(e);return i.shaderSource(n,t),i.compileShader(n),n},s=i.createProgram();i.attachShader(s,o(i.VERTEX_SHADER,n)),i.attachShader(s,o(i.FRAGMENT_SHADER,r)),i.linkProgram(s);let c=()=>{try{if(i.getProgramParameter(s,i.LINK_STATUS)){i.useProgram(s);let e=i.createBuffer();i.bindBuffer(i.ARRAY_BUFFER,e),i.bufferData(i.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),i.STATIC_DRAW);let t=i.getAttribLocation(s,`aPos`);i.enableVertexAttribArray(t),i.vertexAttribPointer(t,2,i.FLOAT,!1,0,0),i.drawArrays(i.TRIANGLES,0,3),i.finish()}}catch{}i.getExtension(`WEBGL_lose_context`)?.loseContext(),t=null,e()};if(!a)return void setTimeout(c,0);let l=()=>i.getProgramParameter(s,a.COMPLETION_STATUS_KHR)?c():setTimeout(l,60);l()})}export{i,t as n,o as r,a as t};