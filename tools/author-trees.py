"""Build GRIT's live common oaks and pines. Original mesh and atlas art.

Run with Python 3, numpy and Pillow. No downloads or game-time generation.
Lengths below are proportions; final bounding boxes are the ten original
catalogue envelopes at f819470. Instance placement is entirely game-owned.
"""
from pathlib import Path
import json, math, random, struct
import numpy as np
from PIL import Image, ImageDraw

DIR = Path(__file__).resolve().parents[1] / 'public/assets/models'
OAK = [(1.8891142,2.4805617,2.773136),(1.6631889,3.1227905,2.5409126),
       (1.2750367,3.4563701,1.561623),(1.5786465,2.7844384,1.8006974),(1.2906859,2.5259571,2.2462841)]
PINE = [(1.9561613,2.7000269,1.8153628),(1.7971678,3.5646868,1.9575042),
        (2.163859,3.3044091,1.9539698),(1.2540677,3.3425248,1.3930497),(1.4726446,2.6948764,1.341445)]
BIRCH = [(1.7018604,3.5737999,2.4797298),(1.4689419,4.0307741,1.6927268),
         (1.5747762,4.0932006,1.7703664),(1.1530064,3.5585016,3.2872556),(1.1872475,5.0091767,1.9334621)]
WILLOW = [(1.4496933,2.8461443,2.5537473),(1.954985,3.3247522,3.1089056),
          (1.3162549,2.3484238,1.9813408),(2.1863892,3.3861066,3.0447364),(1.0099387,2.4152196,2.4902315)]
TAU = 2*math.pi


def atlas():
    # Paint a leafy twig and a needle spray from rachis to tip. Each card
    # maps one entire spray, including the spaces between the leaflets.
    a = Image.new('RGBA',(1024,512),(75,96,56,0)); d=ImageDraw.Draw(a)
    rng=random.Random(1221)
    d.rectangle((0,0,120,511),fill=(105,86,69,255))
    for i in range(950):
        x=rng.randrange(120); y=rng.randrange(-100,512); s=rng.randrange(-29,27)
        col=(106+s,87+s,70+s,255)
        d.line([(x,y),(x+1,y+9),(x-1,y+19),(x+rng.randrange(-3,4),y+rng.randrange(21,95))], fill=col,width=rng.randrange(1,4))
    d.rectangle((62,0,120,511),fill=(188,182,156,255))
    for i in range(240):
        x=rng.randrange(64,119); y=rng.randrange(512); s=rng.randrange(55,153)
        d.line((x,y,min(119,x+rng.randrange(1,15)),y+1), fill=(s,s-3,s-9,255), width=rng.randrange(1,4))

    def twig(p,q,width,col): d.line([tuple(p),tuple(q)],fill=col,width=width)
    def leaf(base,tip,width):
        vec=tip-base; perp=np.array([-vec[1],vec[0]])/np.linalg.norm(vec)*width
        def side(sign):
            return [tuple(base+vec*t+sign*perp*w) for t,w in [(0,0),(.17,.35),(.29,.76),(.36,.53),(.45,1),(.56,.64),(.68,.91),(.76,.51),(.84,.56),(1,0)]]
        s=rng.randrange(-22,19); col=(91+s,123+s,56+s//2,255)
        d.polygon(side(1)+side(-1)[::-1],fill=col)
        d.polygon(side(-1),fill=(80+s,110+s,46+s//2,255))
        twig(base,tip,1,(110+s,134+s,66,255))
    for pine,left in [(False,128),(True,580)]:
        base=np.array([left+214.,505.]); apex=np.array([left+222.,15.]); axis=apex-base
        twig(base,apex,5,(100,83,54,255))
        for k in range(21 if pine else 14):
            t=(k+1)/(23 if pine else 17); sign=(-1)**k; p=base+axis*t
            length=(1-t*.73)*rng.uniform(138,190)
            q=p+np.array([sign*length,-length*rng.uniform(.37,.81)]); twig(p,q,3,(97,92,56,255))
            for j in range(28 if pine else 9):
                v=(j+1)/(30 if pine else 10); b=p+(q-p)*v
                if pine:
                    for s in [-1,1]:
                        n=b+np.array([sign*rng.uniform(8,20),s*rng.uniform(13,32)-8])*(1-.55*v)
                        g=rng.randint(-12,19);twig(b,n,3,(62+g,98+g,69+g,255))
                else:
                    s=(-1)**j
                    e=b+np.array([sign*rng.uniform(19,40),s*rng.uniform(27,51)-9])*(1-.34*v)
                    leaf(b,e,rng.uniform(9,17))
    a.save(DIR/'live-tree-atlas.png',optimize=True)


def v(x,y,z): return np.array((x,y,z),dtype=float)
def unit(x): return x/max(np.linalg.norm(x),1e-12)
UP=v(0,1,0)
def radial(a): return v(math.cos(a),0,math.sin(a))


class Tree:
    def __init__(self,seed,species):
        self.species=species;self.r=random.Random(seed);self.pos=[];self.normal=[];self.uv=[];self.indices=[]

    def tube(self, path, sizes, sides):
        first=len(self.pos); seed=self.r.random()*TAU
        for j,(p,r) in enumerate(zip(path,sizes)):
            tangent=unit(path[min(len(path)-1,j+1)]-path[max(j-1,0)])
            side=unit(np.cross(tangent,v(1,0,0))); across=np.cross(tangent,side)
            for i in range(sides+1):
                angle=seed+i/sides*TAU
                n=side*math.cos(angle)+across*math.sin(angle)
                self.pos.append(p+n*r*(1+.09*math.cos(3*angle+seed))); self.normal.append(n)
                self.uv.append((((65 if self.species=='birchtree' else 3)+52*i/sides)/1024,.01+.98*(1-j/(len(path)-1))))
            if j:
                for i in range(sides):
                    q=first+(j-1)*(sides+1)+i; k=q+sides+1
                    self.indices.extend((q,q+1,k,k,q+1,k+1))

    def spray(self,p,d,length,width,pine):
        # Bent, tapered sprays with volume: the two halves meet at the
        # midrib; no camera-facing billboards or stacked canopy discs.
        along=unit(d); right=unit(np.cross(along,UP)); lift=unit(np.cross(right,along))
        roll=self.r.uniform(-1.1,1.1); side=right*math.cos(roll)+lift*math.sin(roll)
        start=len(self.pos)
        cols=[-1,1]
        for t,span in [(0,.78),(.54,1),(1,.68)]:
            center=p+along*length*t+lift*(.13*length*math.sin(math.pi*t))
            for k in cols:
                self.pos.append(center+side*k*span*width*.5-lift*(abs(k)*width*.13));self.normal.append(unit(UP*.85+side*k*.32+along*.35))
                self.uv.append((((580 if pine else 128)+ (k+1)*213)/1024,(505-490*t)/512))
        for j in [0,1]:
            q=start+j*2;self.indices.extend((q,q+2,q+1,q+1,q+2,q+3))

    def shape(self,pine):
        r=self.r; turn=r.random()*TAU; lean=radial(turn)*r.uniform(.018,.07)
        def stem(y): return UP*y+lean*y*y+radial(turn+1.4)*(.018*math.sin(5*y))
        trunk=[0,.035,.12,.27,.44,.62,.78,.91,1]; rad=.034 if pine else .047
        self.tube([stem(y) for y in trunk],[rad*(1-y)**.77*(1+.65*math.exp(-y*25))+.0008 for y in trunk],9)
        for i in range(6):
            d=radial(i*TAU/6+r.uniform(-.3,.3));self.tube([stem(.08),d*.055+UP*.018,d*r.uniform(.085,.14)+UP*.003],[rad*.59,.02,.002],5)
        if pine:
            for layer in range(10):
                y=.18+.078*layer; count=r.randint(5,7); phase=r.random()*TAU
                for i in range(count):
                    a=phase+TAU*i/count+r.uniform(-.24,.24); d=radial(a)
                    h=y+r.uniform(-.021,.021); span=(1-h)**.85*.42*r.uniform(.7,1.16)
                    p=stem(h); q=p+d*span*.48-UP*span*.16; end=q+d*span*.52+UP*span*.12
                    self.tube([p,q,end],[.009*(1-h)+.002,.0034,.0008],4)
                    for k in range(4):
                        t=.16+k*.23; p0=q+(end-q)*(t-.48)/.52 if t>.48 else p+(q-p)*t/.48
                        for s in [-1,1]:
                            a1=a+s*r.uniform(.55,1.05)*(1-.28*t)
                            self.spray(p0,radial(a1)+UP*r.uniform(-.55,.32),span*(.82-.46*t),span*(.57-.27*t),True)
                    self.spray(end,d+UP*.62,span*.32,span*.18,True)
            for i in range(5):self.spray(stem(.92),radial(turn+TAU*i/5)*.35+UP,.11,.043,True)
        else:
            for i in range(14):
                y=.29+i*.046+r.uniform(-.022,.022); a=turn+i*2.4+r.uniform(-.4,.4); d=radial(a)
                span=(.29+.06*math.sin(i))*(1-.7*y)*r.uniform(.8,1.3); p=stem(y)
                q=p+d*span*.56+UP*r.uniform(.04,.1); fork=q+radial(a+r.uniform(-.25,.25))*span*.46+UP*r.uniform(.06,.14)
                self.tube([p,q,fork],[rad*(1-y)*.83,.017*(1-y*.55),.009*(1-y*.55)],7)
                for j in range(3):
                    a1=a+(j-1)*.91+r.uniform(-.35,.35); anchor=q if j==0 else fork
                    elbow=anchor+radial(a1)*span*r.uniform(.25,.54)+UP*r.uniform(.02,.085)
                    tip=elbow+radial(a1+.25)*span*.26+UP*r.uniform(.04,.11)
                    self.tube([anchor,elbow,tip],[.011*(1-y*.6),.006,.0015],5)
                    for k in range(8):
                        t=(k+1)/9; b=elbow+(tip-elbow)*t; a2=a1+(k%2*2-1)*r.uniform(.36,2.2)
                        if self.species=='willow':
                            self.spray(b,radial(a2)*.4-UP*r.uniform(.45,.98),r.uniform(.16,.33),r.uniform(.07,.12),False)
                        else:
                            self.spray(b,radial(a2)+UP*r.uniform(-.65,.84),r.uniform(.11,.21),r.uniform(.14,.22),False)

    def write(self,name,size):
        pts=np.array(self.pos); lo=pts.min(axis=0); scale=np.array(size)/np.ptp(pts,axis=0)
        pts=(pts-lo)*scale; pts[:,0]-=size[0]/2;pts[:,2]-=size[2]/2
        norms=np.array(self.normal)/scale; norms/=np.linalg.norm(norms,axis=1)[:,None]
        views=[];acc=[];buf=bytearray()
        def add(arr,kind,comp):
            offset=len(buf);raw=arr.tobytes();buf.extend(raw);buf.extend(b'\0'*(-len(buf)%4))
            views.append(dict(buffer=0,byteOffset=offset,byteLength=len(raw)))
            acc.append(dict(bufferView=len(views)-1,componentType=comp,count=len(arr),type=kind))
        add(pts.astype('<f4'),'VEC3',5126);acc[0].update(min=pts.min(axis=0).tolist(),max=pts.max(axis=0).tolist())
        add(norms.astype('<f4'),'VEC3',5126);add(np.array(self.uv,dtype='<f4'),'VEC2',5126);add(np.array(self.indices,dtype='<u2'),'SCALAR',5123)
        mat=dict(name='bark_and_sprays',doubleSided=True,alphaMode='MASK',alphaCutoff=.30,
                 pbrMetallicRoughness=dict(baseColorTexture=dict(index=0),metallicFactor=0,roughnessFactor=.92))
        doc=dict(asset=dict(version='2.0',generator='GRIT live tree author'),scene=0,scenes=[dict(nodes=[0])],nodes=[dict(mesh=0,name=name)],
                 meshes=[dict(primitives=[dict(attributes=dict(POSITION=0,NORMAL=1,TEXCOORD_0=2),indices=3,material=0)])],
                 materials=[mat],textures=[dict(source=0)],images=[dict(uri='live-tree-atlas.png')],buffers=[dict(byteLength=len(buf))],bufferViews=views,accessors=acc)
        data=json.dumps(doc,separators=(',',':')).encode();data+=b' '*(-len(data)%4)
        (DIR/(name+'.glb')).write_bytes(struct.pack('<4sIIII',b'glTF',2,28+len(data)+len(buf),len(data),0x4E4F534A)+data+struct.pack('<II',len(buf),0x004E4942)+buf)


if __name__=='__main__':
    atlas()
    for group,(name,sizes) in enumerate([('commontree',OAK),('pinetree',PINE),('birchtree',BIRCH),('willow',WILLOW)]):
        for i,size in enumerate(sizes,1):
            t=Tree(7151+89*i+group*363,name); t.shape(name=='pinetree'); t.write(f'{name}_{i}',size)
