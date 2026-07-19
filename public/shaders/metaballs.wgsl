fn metaballUnion(a:f32,b:f32,k:f32)->f32{let h=clamp(0.5+0.5*(b-a)/k,0.0,1.0);return mix(b,a,h)-k*h*(1.0-h);}
fn metaballMap(p:vec3f,time:f32)->f32{
  var d=1e6;let k=0.3;
  d=metaballUnion(d,length(p-vec3f(0.25*cos(time*0.7),0.15*sin(time*0.5),0.2*sin(time*0.6)))-0.25,k);
  d=metaballUnion(d,length(p-vec3f(-0.2*cos(time*0.4+1.0),0.1*sin(time*0.8+2.0),-0.15*cos(time*0.3+3.0)))-0.22,k);
  d=metaballUnion(d,length(p-vec3f(0.1*sin(time*0.6+1.5),-0.25*cos(time*0.5+0.5),0.1*sin(time*0.7+2.5)))-0.2,k);
  let a1=time*0.5;d=metaballUnion(d,length(p-vec3f(0.5*cos(a1),0.2*sin(a1*1.3),0.4*sin(a1*0.7)))-0.15,k*0.7);
  let a2=time*0.4+2.0;return metaballUnion(d,length(p-vec3f(0.4*sin(a2*0.8),0.5*cos(a2),0.3*sin(a2*1.1)))-0.12,k*0.5);
}
fn metaballNormal(p:vec3f,t:f32)->vec3f{let e=0.002;return normalize(vec3f(metaballMap(p+vec3f(e,0,0),t)-metaballMap(p-vec3f(e,0,0),t),metaballMap(p+vec3f(0,e,0),t)-metaballMap(p-vec3f(0,e,0),t),metaballMap(p+vec3f(0,0,e),t)-metaballMap(p-vec3f(0,0,e),t)));}
fn metaballColor(h:f32)->vec3f{let k=vec4f(1,2.0/3.0,1.0/3.0,3);let q=abs(fract(h+k.xyz)*6-k.www);return mix(clamp(q-k.xxx,vec3f(0),vec3f(1)),vec3f(1),0.18);}
fn shadeScene(ro:vec3f,rd:vec3f,maxTravel:f32,time:f32)->SceneSample{var travel=0.0;let limit=max(18.0,maxTravel);for(var i=0u;i<72u;i++){let p=ro+rd*travel;let d=metaballMap(p,time);if(d<0.0025){let n=metaballNormal(p,time);let dif=max(dot(n,normalize(vec3f(0.6,0.8,0.5))),0.0);let rim=pow(1.0-max(dot(-rd,n),0.0),3.0);let col=metaballColor(fract(length(p)*0.5+time*0.04))*(0.48+dif*0.95)+vec3f(0.25,0.5,1)*rim*0.55;return SceneSample(col*exp(-travel*0.06),1,travel,true);}travel+=max(d*0.82,0.002);if(travel>limit){break;}}return SceneSample(vec3f(0),0,travel,false);}
