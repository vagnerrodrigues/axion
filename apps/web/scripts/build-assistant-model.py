"""Gera public/ai-assistant: ajusta a cabeça do USC ICT FaceKit (MIT) ao rosto da imagem de referência e exporta um GLB
rigado. Uso: python3 build-assistant-model.py <pasta do ICT-FaceKit> <referencia.png> <landmarks-mediapipe.json> <saida>"""
import json, struct, numpy as np, sys
from PIL import Image
SRC = sys.argv[1]; REF = sys.argv[2]; LM = sys.argv[3]; OUT = sys.argv[4]
def obj(path, faces=False):
    V, F = [], []
    for line in open(path):
        if line.startswith("v "): V.append([float(x) for x in line.split()[1:4]])
        elif faces and line.startswith("f "): F.append([int(t.split("/")[0]) - 1 for t in line.split()[1:]])
    return (np.array(V), F) if faces else np.array(V)
M = f"{SRC}/FaceXModel"
V0, F = obj(f"{M}/generic_neutral_mesh.obj", True)
info = json.load(open(f"{M}/vertex_indices.json"))
lmv = np.array(info["idx_to_landmark_verts"])
I = np.stack([obj(f"{M}/identity{i:03d}.obj") - V0 for i in range(100)])
NAMES = ["eyeBlink_L","eyeBlink_R","eyeLookUp_L","eyeLookUp_R","eyeLookDown_L","eyeLookDown_R","eyeLookIn_L","eyeLookIn_R","eyeLookOut_L","eyeLookOut_R",
  "eyeWide_L","eyeWide_R","eyeSquint_L","eyeSquint_R","jawOpen","mouthClose","mouthFunnel","mouthPucker","mouthSmile_L","mouthSmile_R",
  "mouthLowerDown_L","mouthLowerDown_R","mouthUpperUp_L","mouthUpperUp_R","browInnerUp_L","browInnerUp_R","browDown_L","browDown_R","browOuterUp_L","browOuterUp_R",
  "mouthStretch_L","mouthStretch_R","mouthPress_L","mouthPress_R","mouthRollLower","mouthRollUpper","mouthShrugUpper","cheekRaiser_L","cheekRaiser_R"]
E = {n: obj(f"{M}/{n}.obj") - V0 for n in NAMES}
lm = np.array(json.load(open(LM)))
# mediapipe -> 68 pontos (ordem dlib)
MP = [162,234,93,58,172,136,149,148,152,377,378,365,397,288,323,454,389, 71,63,105,66,107,336,296,334,293,301, 168,197,5,4,75,97,2,326,305,
      33,160,158,133,153,144,362,385,387,263,373,380, 61,39,37,0,267,269,291,405,314,17,84,181,78,82,13,312,308,317,14,87]
T = lm[MP]
W = np.ones(68); W[:17] = .25; W[17:27] = .6; W[36:48] = 2; W[48:] = 1.5
def rot(a):
    x,y,z = a; cx,sx,cy,sy,cz,sz = np.cos(x),np.sin(x),np.cos(y),np.sin(y),np.cos(z),np.sin(z)
    return np.array([[cz,-sz,0],[sz,cz,0],[0,0,1]]) @ np.array([[cy,0,sy],[0,1,0],[-sy,0,cy]]) @ np.array([[1,0,0],[0,cx,-sx],[0,sx,cx]])
def proj(P, q):
    s,tx,ty = q[:3]; R = rot(q[3:]); p = P @ R.T
    return np.stack([s*p[:,0]+tx, -s*p[:,1]+ty], 1)
EX = ["eyeBlink_L","eyeBlink_R","jawOpen","mouthClose","mouthSmile_L","mouthSmile_R","mouthFunnel","browInnerUp_L","browInnerUp_R"]
B = np.concatenate([I[:,lmv], np.stack([E[n][lmv] for n in EX])])   # (109,68,3)
lam = np.r_[np.full(100, 900.0), np.full(len(EX), 400.0)]
c = np.zeros(len(B)); q = np.array([(T[45,0]-T[36,0])/np.ptp(V0[lmv[[36,45]],0]), 700, 700, 0,0,0.])
for it in range(14):
    P = V0[lmv] + np.tensordot(c, B, 1)
    for _ in range(8):  # pose: Gauss-Newton numérico
        r = ((proj(P,q)-T)*W[:,None]).ravel()
        J = np.stack([(((proj(P,q+d)-T)*W[:,None]).ravel()-r)/np.linalg.norm(d) for d in np.diag([1e-3,1e-2,1e-2,1e-4,1e-4,1e-4])],1)
        reg = np.diag([0,0,0,4e5,4e5,4e5])
        q = q - np.linalg.solve(J.T@J + reg, J.T@r + reg@q)
    R = rot(q[3:]); s = q[0]
    Br = (B @ R.T)[:,:,:2] * np.array([s,-s]) * W[None,:,None]
    r0 = (T - proj(V0[lmv], q)) * W[:,None]
    A = Br.reshape(len(B), -1).T
    c = np.linalg.solve(A.T@A + np.diag(lam), A.T@r0.ravel())
    c[100:] = np.clip(c[100:], 0, 1)
expr = dict(zip(EX, c[100:]))
P = V0 + np.tensordot(c[:100], I, 1)
Pfit = P + sum(E[n]*w for n,w in expr.items())
err = proj(Pfit[lmv], q) - T
print("erro médio px antes da correção", np.linalg.norm(err,axis=1).mean(), {k: round(float(v),2) for k,v in expr.items()})
# correção final em 2D: os pontos do rosto caem exatamente sobre os da referência (RBF gaussiana suavizada)
uv = proj(Pfit, q); src = proj(Pfit[lmv], q)
K = lambda a,b,sig: np.exp(-((a[:,None]-b[None])**2).sum(-1)/(2*sig**2))
wts = np.linalg.solve(K(src,src,55)+np.diag(.12/W**2), -err)
near = K(uv, src, 55).max(1)
delta = K(uv, src, 55) @ wts
delta *= np.clip(near*2.5,0,1)[:,None]
skin_end = 14062
R = rot(q[3:]); s = q[0]
dxy = np.stack([delta[:,0]/s, -delta[:,1]/s, np.zeros(len(V0))],1)
dxy[21451:23020+1] = dxy[21451:23021].mean(0); dxy[23021:24591] = dxy[23021:24591].mean(0)  # olhos não deformam
def world(p): return p
img = Image.open(REF).convert("RGB"); IW, IH = img.size
CX, CY = IW/2, IH/2
def place(p):  # espaço da imagem, em centenas de pixels, y para cima
    r = p @ R.T
    return np.stack([(s*r[:,0]+q[1]-CX)/100, -(-s*r[:,1]+q[2]-CY)/100, s*r[:,2]/100], 1)
def vec(d): r = d @ R.T; return r*s/100
base = place(P) + vec(dxy)
fit = place(Pfit) + vec(dxy)
zmid = np.median(fit[lmv,2]); base[:,2] -= zmid; fit[:,2] -= zmid
UV = np.stack([(fit[:,0]*100+CX)/IW, (CY-fit[:,1]*100)/IH], 1)
rng = lambda a,b: (a,b)
GROUPS = {"skin":[(0,9409),(9409,11248),(13294,14062)], "socket":[(11248,13294)], "teeth":[(17039,21451)], "eyes":[(21451,23021),(23021,24591)]}
def normals(P, tris):
    n = np.zeros_like(P); a,b,cc = P[tris[:,0]],P[tris[:,1]],P[tris[:,2]]; fn = np.cross(b-a,cc-a)
    for i in range(3): np.add.at(n, tris[:,i], fn)
    return n/(np.linalg.norm(n,axis=1,keepdims=True)+1e-9)
blob = bytearray(); views = []; acc = []
def view(a, target=None):
    while len(blob)%4: blob.append(0)
    v = {"buffer":0,"byteOffset":len(blob),"byteLength":a.nbytes}
    if target: v["target"]=target
    blob.extend(a.tobytes()); views.append(v); return len(views)-1
def accessor(a, ct, typ, target=None, minmax=False):
    d = {"bufferView":view(a,target),"componentType":ct,"count":len(a),"type":typ}
    if minmax: d["min"]=a.min(0).tolist(); d["max"]=a.max(0).tolist()
    acc.append(d); return len(acc)-1
meshes=[]; nodes=[]
for name, ranges in GROUPS.items():
    idx = np.concatenate([np.arange(a,b) for a,b in ranges]); remap = -np.ones(len(V0),int); remap[idx]=np.arange(len(idx))
    tris=[]
    for f in F:
        g = remap[f]
        if (g>=0).all():
            for k in range(1,len(g)-1): tris.append([g[0],g[k],g[k+1]])
    tris = np.array(tris)
    pos = base[idx].astype("f4"); nrm = normals(base[idx], tris).astype("f4")
    attrs = {"POSITION":accessor(pos,5126,"VEC3",34962,True),"NORMAL":accessor(nrm,5126,"VEC3",34962),"TEXCOORD_0":accessor(UV[idx].astype("f4"),5126,"VEC2",34962)}
    targets=[]; used=[]
    for n in NAMES:
        d = vec(E[n][idx]).astype("f4"); nz = np.flatnonzero(np.linalg.norm(d,axis=1)>2e-3)
        a = {"componentType":5126,"count":len(idx),"type":"VEC3","min":np.minimum(d.min(0),0).tolist(),"max":np.maximum(d.max(0),0).tolist()}
        if len(nz): a["sparse"]={"count":len(nz),"indices":{"bufferView":view(nz.astype("u2")),"componentType":5123},"values":{"bufferView":view(d[nz])}}
        else: a["bufferView"]=view(d)
        acc.append(a); targets.append({"POSITION":len(acc)-1})
    meshes.append({"name":name,"primitives":[{"attributes":attrs,"indices":accessor(tris.ravel().astype("u2"),5123,"SCALAR",34963),"targets":targets}],"extras":{"targetNames":NAMES}})
    nodes.append({"name":name,"mesh":len(meshes)-1})
def eye(a,b):
    p = base[a:b]; cen = (p.max(0)+p.min(0))/2; return [round(float(x),4) for x in cen], round(float((p.max(0)-p.min(0))[0]/2),4)
meta = {"eyes":[eye(21451,23021), eye(23021,24591)], "image":[IW,IH], "chin":[round(float(x),3) for x in base[lmv[8]]], "mouth":[round(float(x),3) for x in base[lmv[62]]]}
gl = {"asset":{"version":"2.0","generator":"axion","copyright":"Base: USC ICT FaceKit (MIT)"},"scene":0,"scenes":[{"nodes":list(range(len(nodes))),"extras":meta}],"nodes":nodes,"meshes":meshes,"accessors":acc,"bufferViews":views,"buffers":[{"byteLength":len(blob)}]}
j = json.dumps(gl,separators=(",",":")).encode(); j += b" "*((4-len(j)%4)%4)
while len(blob)%4: blob.append(0)
with open(f"{OUT}/assistant.glb","wb") as f:
    f.write(struct.pack("<III",0x46546C67,2,12+8+len(j)+8+len(blob))+struct.pack("<II",len(j),0x4E4F534A)+j+struct.pack("<II",len(blob),0x004E4942)+bytes(blob))
img.resize((1120, round(IH*1120/IW))).save(f"{OUT}/reference.jpg", quality=88)
print(meta, "glb MB", (len(blob)+len(j))/1e6)
