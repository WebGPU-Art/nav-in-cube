fn gyroidDE(p: vec3f, time: f32) -> f32 {
  var g = sin(p.x)*cos(p.y) + sin(p.y)*cos(p.z) + sin(p.z)*cos(p.x);
  g += 0.15*sin(p.x*0.5 + time*0.3)*cos(p.z*0.7 + time*0.2);
  return g*0.3;
}
fn gyroidNormal(p: vec3f, time: f32) -> vec3f {
  let e=0.003;
  return normalize(vec3f(gyroidDE(p+vec3f(e,0,0),time)-gyroidDE(p-vec3f(e,0,0),time),gyroidDE(p+vec3f(0,e,0),time)-gyroidDE(p-vec3f(0,e,0),time),gyroidDE(p+vec3f(0,0,e),time)-gyroidDE(p-vec3f(0,0,e),time)));
}
fn gyroidHsv(h: f32) -> vec3f { let k=vec4f(1,2.0/3.0,1.0/3.0,3);let p=abs(fract(h+k.xyz)*6-k.www);return clamp(p-k.xxx,vec3f(0),vec3f(1)); }
fn shadeScene(ro: vec3f, rd: vec3f, maxTravel: f32, time: f32) -> SceneSample {
  var travel=0.0;let limit=max(25.0,maxTravel);
  for(var i=0u;i<72u;i++){let p=ro+rd*travel;let d=gyroidDE(p,time);if(abs(d)<0.004){let n=gyroidNormal(p,time);let dif=max(dot(n,normalize(vec3f(0.5,1,0.4))),0.0);let amb=0.32+0.68*abs(n.y);let rim=pow(1.0-max(dot(-rd,n),0.0),3.0);let hue=fract(n.x*0.5+n.y*0.3+n.z*0.2+time*0.03);let col=gyroidHsv(hue)*(0.32+dif*1.0+amb*0.38)+vec3f(0.2,0.55,1)*rim*0.5;return SceneSample(col*exp(-travel*0.07),1,travel,true);}travel+=max(abs(d)*0.78,0.012);if(travel>limit){break;}}
  return SceneSample(vec3f(0),0,travel,false);
}
