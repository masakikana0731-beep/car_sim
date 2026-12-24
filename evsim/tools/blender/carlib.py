# 車体を Blender（bpy）で組み立てて軽い GLB にするための道具。単位 mm、x 後ろ+、y 右+、z 上+、原点＝前輪の接地点。
# 描画専用。走りの計算（CdA など）はこの形を使わない。形は公表寸法に合わせた近似で、図面・実車の計測データ・ロゴは使っていない。
import bpy, bmesh, math, random
from mathutils import Vector as V, Euler
from mathutils.bvhtree import BVHTree
from mathutils.geometry import barycentric_transform
def curve(P):   # 単調3次
    X, Y = zip(*P); n = len(P); D = [(Y[i+1]-Y[i])/(X[i+1]-X[i]) for i in range(n-1)]
    M = [D[0]] + [0 if D[i-1]*D[i] <= 0 else 2*D[i-1]*D[i]/(D[i-1]+D[i]) for i in range(1, n-1)] + [D[-1]]
    def f(x):
        if x <= X[0]: return Y[0]
        if x >= X[-1]: return Y[-1]
        i = max(k for k in range(n-1) if X[k] <= x); h = X[i+1]-X[i]; t = (x-X[i])/h
        return (2*t**3-3*t*t+1)*Y[i]+(t**3-2*t*t+t)*h*M[i]+(3*t*t-2*t**3)*Y[i+1]+(t**3-t*t)*h*M[i+1]
    return f
smo = lambda a, b, x: (lambda t: t*t*(3-2*t))(min(1, max(0, (x-a)/(b-a))))
lerp = lambda a, b, t: a+(b-a)*t
MAT = {}; NAMES = []; PARTS = []
#            色（線形）            粗さ 金属 発光
MATS = {'paint': ((.42, .016, .03), .32, .2, 0), 'paint2': ((.02, .021, .023), .3, .2, 0), 'glass': ((.0022, .0028, .0036), .04, 0, 0), 'dark': ((.0055, .0056, .0065), .6, 0, 0), 'metal': ((.32, .33, .345), .3, .8, 0),
  'accent': ((.55, .06, .012), .4, 0, 0), 'plate': ((.8, .8, .78), .5, 0, 0), 'lampw': ((1, 1, 1), .3, 0, 1.6), 'lampr': ((.6, .008, .006), .3, 0, 1.0), 'red': ((.16, .004, .006), .1, 0, 0)}
def materials(over):
    for n, d in MATS.items():
        c, r, m, e = over.get(n, d); q = bpy.data.materials.new(n); q.use_nodes = True; b = q.node_tree.nodes['Principled BSDF']; b.inputs['Base Color'].default_value = (*c, 1); b.inputs['Roughness'].default_value = r; b.inputs['Metallic'].default_value = m
        if e: b.inputs['Emission Color'].default_value = (*c, 1); b.inputs['Emission Strength'].default_value = e
        MAT[n] = q; NAMES.append(n)
def mk(name, verts, faces, mat='paint', mats=None, smooth=True):
    me = bpy.data.meshes.new(name); me.from_pydata([tuple(v) for v in verts], [], faces); o = bpy.data.objects.new(name, me); col.objects.link(o)
    for n in NAMES: me.materials.append(MAT[n])
    for i, p in enumerate(me.polygons): p.material_index = NAMES.index(mats[i] if mats else mat); p.use_smooth = smooth
    return o
def bm_do(o, f):
    b = bmesh.new(); b.from_mesh(o.data); f(b); b.to_mesh(o.data); b.free(); o.data.update()
def clean(o, d=.05): bm_do(o, lambda b: (bmesh.ops.remove_doubles(b, verts=b.verts, dist=d), bmesh.ops.recalc_face_normals(b, faces=b.faces)))

# ---- 車種の設定 ----
def setup(cfg):
    g = globals(); bpy.ops.wm.read_factory_settings(use_empty=True); g['col'] = bpy.context.scene.collection; g['C'] = bpy.context; materials(cfg.get('mats', {}))
    g.update(FO=cfg['fo'], OL=cfg['ol'], WB=cfg['wb'], TR=cfg['tr'], RA=cfg['tr']+cfg.get('arch', 33), HW=cfg['wd']/2, X0=-cfg['fo'], X1=cfg['ol']-cfg['fo'], CF=cfg)
    for k in ('hood', 'crest', 'plan', 'sill'): g[k] = curve(cfg[k])
    g['WN'] = cfg.get('wn', HW-88); g['SP'] = curve(cfg.get('sp', [(-.1, -46), (0, -26), (.12, -9), (.3, -12), (.55, -5), (.74, 0), (.9, -12), (1.03, -40)])); g['NP'] = curve(cfg['nose'][2]); g['TP'] = curve(cfg['tail'][2])
    r = cfg['cab']; f = [curve([(p[0], p[k]) for p in r]) for k in range(1, 6)]
    # 屋根：中央の線 M と、柱〜屋根の縁の線 Q、窓の下の線 B。行は [順番, 中央x, 中央z, 縁のxのずれ, 縁のy, 縁の下がり]
    g['M'] = lambda s: V((f[0](s), 0, f[1](s))); g['Q'] = lambda s: V((f[0](s)+f[2](s), f[3](s), f[1](s)-f[4](s)))
    ins, bz = cfg.get('inset', 68), cfg.get('beltdrop', 22)
    def B(s): q = Q(s); x = min(X1-20, max(X0+60, q.x)); z = crest(x)-bz; return V((q.x, max(side(x, z)-ins, q.y*.98), z))
    g['B'] = B

EDGE = [(0, 0, 0), (.36, 0, -3), (.62, .5, -11), (.83, 1, 0), (.94, 1, -24), (1.02, 1, -58)]
def H(x, y):
    t = abs(y)/plan(x); c, f = hood(x), crest(x); return curve([(a, lerp(c, f, k)+d) for a, k, d in CF.get('edge', EDGE)])(t)
def side(x, z):
    z0, z1 = sill(x), crest(x)-CF.get('top', 50); h = (z-z0)/(z1-z0); mid = smo(RA-68, RA+272, x)*(1-smo(WB-RA-277, WB-RA+23, x))
    k = CF.get('scal', 22); w = plan(x)+SP(h); w -= mid*k*math.exp(-((h-.36)/.17)**2); w += mid*k*.72*math.exp(-((h-.06)/.09)**2)
    ln = CF.get('line', (.70, .80, 7)); w += ln[2]*math.exp(-((h-lerp(ln[0], ln[1], smo(300, WB-275, x)))/.045)**2)*smo(150, 500, x)*(1-smo(X1-420, X1-120, x))
    for a, g in zip((0, WB), CF.get('flare', (20, 26))):
        d = math.hypot(x-a, z-TR)
        if d < RA+230: w += g*math.exp(-((d-RA)/75)**2)
    return min(w, HW)
def nose(y, z): s, e, _ = CF['nose']; return X0+14+s*min(1.15, abs(y)/WN)**e+NP(z)
def tail(y, z): s, e, _ = CF['tail']; return X1-s*min(1.15, abs(y)/WN)**e-TP(z)
NX, NY, NZ = 150, 30, 30
def shape(i, j, k):   # 箱の格子の表面の点を、上面の高さ・側面の幅・前後面の位置で曲げる
    s, t, u = i/NX, j/NY, k/NZ; s = lerp(s, .5-.5*math.cos(math.pi*s), .35); y = t*WN; x = 0
    for q in range(3):
        zt = H(min(X1, max(X0, x)), min(y, plan(x))) if q else 600; z0 = sill(x)-(10 if j < NY else 0); z = lerp(z0, zt, u); x = lerp(nose(y, z), tail(y, z), s)
        W = side(x, z); e = min(s, 1-s)*OL; W -= CF.get('corner', 42)*max(0, 1-e/200)**2.2; y = t*W
    return V((x, y, z))
def lower():
    idx, vs, fs = {}, [], []
    def g(i, j, k):
        if (i, j, k) not in idx: idx[i, j, k] = len(vs); vs.append(shape(i, j, k))
        return idx[i, j, k]
    for i in range(NX):
        for j in range(NY): fs.append((g(i, j, NZ), g(i, j+1, NZ), g(i+1, j+1, NZ), g(i+1, j, NZ))); fs.append((g(i, j, 0), g(i+1, j, 0), g(i+1, j+1, 0), g(i, j+1, 0)))
        for k in range(NZ): fs.append((g(i, NY, k), g(i+1, NY, k), g(i+1, NY, k+1), g(i, NY, k+1))); fs.append((g(i, 0, k), g(i, 0, k+1), g(i+1, 0, k+1), g(i+1, 0, k)))
    for j in range(NY):
        for k in range(NZ): fs.append((g(0, j, k), g(0, j+1, k), g(0, j+1, k+1), g(0, j, k+1))); fs.append((g(NX, j, k), g(NX, j, k+1), g(NX, j+1, k+1), g(NX, j+1, k)))
    o = mk('lower', vs, fs)
    def sm(b):   # 角を丸める
        for _ in range(5): bmesh.ops.smooth_vert(b, verts=[v for v in b.verts if v.co.y > 1], factor=.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
        bmesh.ops.subdivide_edges(b, edges=[], cuts=0)
    bm_do(o, sm); clean(o); return o
def cabin():
    NS, NT, NW = 110, 26, 14; roof = 'paint2' if CF.get('two') else 'paint'; ZB = CF.get('cabz', 800); vs, fs, mt = [], [], []; W = NT+NW+1
    for i in range(NS+1):
        s = i/NS; a, b, c = M(s), Q(s), B(s)
        for j in range(NT+1): t = j/NT; t = 1-(1-t)**1.25; vs.append(V((lerp(a.x, b.x, t**2.3), b.y*t, lerp(a.z, b.z, t**2.7))))
        for j in range(1, NW+1): t = j/NW; p = b.lerp(c, t); p.y += CF.get('bulge', 16)*math.sin(math.pi*t); vs.append(p)
    for i in range(NS):
        s = (i+.5)/NS
        for j in range(W-1):
            t = (j+.5)/NT; t = 1-(1-min(1, t))**1.25; m = roof if s > CF.get('roof0', .3) else 'paint'
            if j < NT:
                m = roof if s > CF.get('roof0', .3) else 'paint'
                for a_, b_, t_ in CF['glass']:
                    if a_ < s < b_ and t < t_: m = 'glass'; break
                    if a_-.011 < s < b_+.011 and t < t_+.03: m = 'dark'
            fs.append((i*W+j, i*W+j+1, (i+1)*W+j+1, (i+1)*W+j)); mt.append(m)
    n = len(vs)   # 底と両端と中央を閉じる
    for i in range(NS+1): vs.append(V((vs[i*W].x, 0, ZB))); vs.append(V((vs[i*W+W-1].x, vs[i*W+W-1].y, ZB)))
    for i in range(NS):
        a, b = n+2*i, n+2*i+2; fs += [(a, b, b+1, a+1), (i*W, (i+1)*W, b, a), (i*W+W-1, a+1, b+1, (i+1)*W+W-1)]; mt += ['paint']*3
    fs += [tuple([n, n+1]+[j for j in range(W-1, -1, -1)]), tuple([n+2*NS+1, n+2*NS]+[NS*W+j for j in range(W)])]; mt += ['paint']*2
    o = mk('cabin', vs, fs, mats=mt)
    clean(o); return o
# ---- 面に沿わせる道具：指定の向きから光線を当てて位置を決める ----
def bvh(*os):
    vs, fs = [], []
    for o in os: n = len(vs); vs += [v.co.copy() for v in o.data.vertices]; fs += [tuple(n+i for i in p.vertices) for p in o.data.polygons]
    return BVHTree.FromPolygons(vs, fs)
DIR = {'f': (lambda a, b: V((-3000, a, b)), V((1, 0, 0))), 'r': (lambda a, b: V((6000, a, b)), V((-1, 0, 0))), 's': (lambda a, b: V((a, 3000, b)), V((0, -1, 0))), 't': (lambda a, b: V((a, b, 4000)), V((0, 0, -1)))}
def hit(T, ax, a, b):
    y = a if ax in 'fr' else b; q = max(1.5, y); o, d = DIR[ax][0](q if ax in 'fr' else a, q if ax == 't' else b), DIR[ax][1]; p, n, *_ = T.ray_cast(o, d)
    if p is None: raise ValueError((ax, a, b))
    if ax != 's': p = V((p.x, p.y+y-q, p.z))
    return p, (n if n.dot(d) < 0 else -n), d
def dens(P, step=30, close=True, r=0):   # 角を丸めて、細かく刻む
    n = len(P); out = []
    if r:
        R = []
        for i, p in enumerate(P):
            p = V(p); 
            if not close and i in (0, n-1): R.append(p); continue
            a, b = V(P[i-1]), V(P[(i+1) % n]); la, lb = (a-p).length, (b-p).length; u, w = p+(a-p)*min(.45, r/la), p+(b-p)*min(.45, r/lb)
            for k in range(5): t = k/4; R.append(u*(1-t)**2+p*2*t*(1-t)+w*t*t)
        P = R; n = len(P)
    for i in range(n if close else n-1):
        a, b = V(P[i]), V(P[(i+1) % n]); k = max(1, int((b-a).length/step))
        for q in range(k): out.append(a.lerp(b, q/k))
    if not close: out.append(V(P[-1]))
    return out
def fill(poly, T, ax, off, step=38):   # 多角形の内側も点を打って、曲面に沿った板にする
    b = bmesh.new(); vs = [b.verts.new((p.x, p.y, 0)) for p in poly]; f = b.faces.new(vs); bmesh.ops.triangulate(b, faces=[f])
    for _ in range(4):
        es = [e for e in b.edges if e.calc_length() > step*1.6 and not e.is_boundary]
        if not es: break
        bmesh.ops.subdivide_edges(b, edges=es, cuts=1); bmesh.ops.triangulate(b, faces=[f for f in b.faces if len(f.verts) > 3])
    b.verts.ensure_lookup_table(); b.verts.index_update(); P = []
    for v in b.verts: p, n, d = hit(T, ax, v.co.x, v.co.y); P.append((p, n, d))
    F = [tuple(v.index for v in f.verts) for f in b.faces]; E = [(e.verts[0].index, e.verts[1].index) for e in b.edges if e.is_boundary]; b.free(); return P, F, E
def recess(o, T, ax, poly, depth, mat, r=14):   # くぼませて、内側を mat にする
    P, F, E = fill(dens(poly, 32, r=r), T, ax, 0); n = len(P); vs = [p-d*60 for p, _, d in P]+[p+d*depth for p, _, d in P]
    fs = [f for f in F]+[tuple(n+i for i in f[::-1]) for f in F]+[(a, b, n+b, n+a) for a, b in E]; c = mk('cut', vs, fs, mat); bm_do(c, lambda b: bmesh.ops.recalc_face_normals(b, faces=b.faces)); boolean(o, c)
def boolean(o, c, op='DIFFERENCE'):
    md = o.modifiers.new('b', 'BOOLEAN'); md.object = c; md.operation = op; md.solver = 'EXACT'; md.material_mode = 'TRANSFER'
    dg = C.evaluated_depsgraph_get(); me = bpy.data.meshes.new_from_object(o.evaluated_get(dg)); o.modifiers.clear(); o.data = me; bpy.data.objects.remove(c)
def plate(T, ax, poly, mat, off=1.2, r=10, step=38):   # 面の上に貼る薄い板
    P, F, E = fill(dens(poly, step, r=r), T, ax, off, step); PARTS.append(o := mk('plate', [p-d*off for p, n, d in P], F, mat)); orient(o, DIR[ax][1]); return o
def orient(o, d):
    def f(b):
        for q in b.faces:
            q.normal_update()
            if q.normal.dot(d) > 0: q.normal_flip()
    bm_do(o, f)
def ribbon(T, ax, path, w, mat='dark', off=.9, r=0, close=False, step=45):   # 合わせ目などの細い帯
    P = dens(path, step, close, r); n = len(P); vs, fs = [], []
    for i, p in enumerate(P):
        a, b = P[i-1] if (i or close) else p, P[(i+1) % n] if (i < n-1 or close) else p; t = (b-a).normalized(); q = V((-t.y, t.x))*w/2
        for s in (1, -1): h, nn, d = hit(T, ax, *(p+q*s)); vs.append(h+nn*off)
    for i in range(n if close else n-1): j = (i+1) % n; fs.append((2*i, 2*i+1, 2*j+1, 2*j))
    PARTS.append(o := mk('rib', vs, fs, mat)); orient(o, DIR[ax][1]); return o
def prim(kind, loc, dim, mat, rot=(0, 0, 0), seg=20, bev=0):
    b = bmesh.new()
    if kind == 'box': bmesh.ops.create_cube(b, size=1)
    if kind == 'ball': bmesh.ops.create_uvsphere(b, u_segments=seg, v_segments=seg//2, radius=.5)
    if kind == 'cyl': bmesh.ops.create_cone(b, cap_ends=False, segments=seg, radius1=.5, radius2=.5, depth=1)
    for v in b.verts: v.co = V((v.co.x*dim[0], v.co.y*dim[1], v.co.z*dim[2]))
    if bev: bmesh.ops.bevel(b, geom=b.edges[:], offset=bev, segments=2, affect='EDGES', profile=.6)
    m = Euler(rot).to_matrix()
    for v in b.verts: v.co = m @ v.co+V(loc)
    me = bpy.data.meshes.new(kind); b.to_mesh(me); b.free(); o = bpy.data.objects.new(kind, me); col.objects.link(o)
    for n in NAMES: me.materials.append(MAT[n])
    for p in me.polygons: p.material_index = NAMES.index(mat); p.use_smooth = kind != 'box' or bev > 0
    PARTS.append(o); return o

def arches():
    for a in (0, WB):
        vs, fs = [], []; n = 56; yi = HW-CF.get('archd', 298)
        for k in range(n): q = 2*math.pi*k/n; vs += [V((a+RA*math.cos(q), yi, TR+RA*math.sin(q))), V((a+RA*math.cos(q), HW+120, TR+RA*math.sin(q)))]
        for k in range(n): j = (k+1) % n; fs.append((2*k, 2*j, 2*j+1, 2*k+1))
        fs += [tuple(2*k for k in range(n))[::-1], tuple(2*k+1 for k in range(n))]; c = mk('arch', vs, fs, 'dark'); clean(c); boolean(low, c)
        prim('box', (a, yi/2, TR+RA-60), (2*RA-60, yi, 10), 'dark')
def begin(cfg):
    setup(cfg); g = globals(); g['low'], g['cab'] = lower(), cabin(); g['T0'], g['TC'] = bvh(low), bvh(cab); g['TA'] = bvh(low, cab); arches()
def rims(mat='paint', wide=0):   # アーチの縁：車体に沿う細い丸棒で、切り口をきれいに見せる。wide で樹脂の幅広い縁
    for a in (0, WB):
        n, K, rr, P = 44, 8 if wide else 6, RA+5+wide/2, []
        for i in range(n+1):
            q = lerp(-.8, math.pi+.8, i/n); u = V((math.cos(q), 0, math.sin(q))); x, z = a+rr*u.x, TR+rr*u.z
            if z < sill(x)+4 or not X0+20 < x < X1-20: continue
            try: p = hit(T0, 's', x, z)[0]
            except ValueError: continue
            if p.y > HW-120: P.append((u, p.y))
        vs, fs = [], []
        for u, y in P:
            for k in range(K): w = 2*math.pi*k/K; vs.append(V((a, y-4, TR))+u*(RA+2+wide/2+(9+wide/2)*math.cos(w))+V((0, 8*math.sin(w), 0)))
        for i in range(len(P)-1): fs += [(i*K+k, i*K+(k+1) % K, (i+1)*K+(k+1) % K, (i+1)*K+k) for k in range(K)]
        PARTS.append(o := mk('lip', vs, fs, mat)); bm_do(o, lambda b: bmesh.ops.recalc_face_normals(b, faces=b.faces))
def pillar(a, b, low_=22, up=34, mat='dark'):   # 窓と窓の間の黒い柱
    plate(TC, 's', [(a-3, crest(a)+low_), (b+3, crest(b)+low_), (b+3, roofz(b)-up), (a-3, roofz(a)-up)], mat, 1.5, 2)
def loft(P, mat):   # 角材を線に沿わせる：[中心, 幅, 高さ]
    vs, fs = [], []
    for (x, y, z), w, h in P: vs += [V((x, y-w, z-h)), V((x, y+w, z-h)), V((x, y+w, z+h)), V((x, y-w, z+h))]
    for i in range(len(P)-1): a = 4*i; fs += [(a+k, a+(k+1) % 4, a+4+(k+1) % 4, a+4+k) for k in range(4)]
    fs += [(3, 2, 1, 0), tuple(len(vs)-4+k for k in range(4))]; o = mk('loft', vs, fs, mat, smooth=False); clean(o); PARTS.append(o)

def skirt(h=20, z=0, mat='dark', out=0):   # 横の裾
    a, b = RA+27, WB-RA-15; loft([((lerp(a, b, t), side(lerp(a, b, t), sill(lerp(a, b, t))+26)-4+out+6*math.sin(math.pi*t), sill(lerp(a, b, t))+6+z), 24, h) for t in (0, .2, .5, .8, 1)], mat)
def chin(z, th=14, out=24, mat='dark'):   # 顎の板
    vs, fs = [], []
    for k in range(25): y = WN*k/24; x = nose(y, z); vs += [V((x-out, y, z-th/2)), V((x-out, y, z+th/2)), V((x+120, y, z+th)), V((x+120, y, z-th-10))]
    for k in range(24): fs += [(4*k+q, 4*k+4+q, 4*k+4+(q+1) % 4, 4*k+(q+1) % 4) for q in range(4)]
    PARTS.append(o := mk('chin', vs, fs, mat)); bm_do(o, lambda b: bmesh.ops.recalc_face_normals(b, faces=b.faces))
def mirror(x, z, y=None, dim=(165, 215, 128), mat='paint'):
    y = y or HW+18; prim('ball', (x, y, z), dim, mat, (0, 0, -.18), 20); prim('ball', (x+dim[0]*.21, y, z), (dim[0]*.67, dim[1]*.89, dim[2]*.85), 'glass', (0, 0, -.18), 16); prim('box', (x+20, y-105, z-50), (80, 130, 16), 'dark', (.45, 0, 0), bev=5)
def roofz(x):   # 屋根の縁の高さ（x の位置で）
    b = min((abs(Q(s/200).x-x), s) for s in range(20, 175)); return Q(b[1]/200).z
def window(x0, x1, slant=(0, 0), low_=20, up=34, r=12, mat='glass', trim='dark', cap=None):   # 横窓。上の線は屋根の縁に、下の線は肩に沿わせる
    n = max(3, int((x1-x0)/90)); xs = [lerp(x0, x1, i/n) for i in range(n+1)]; bot = [(x, crest(x)+low_) for x in xs]; top = [(x+0, roofz(x)-up) for x in [lerp(x0+slant[0], x1+slant[1], i/n) for i in range(n+1)]]
    if cap: top = [(x, min(z, cap)) for x, z in top]
    P = bot+[p for p in top[::-1] if p[1] > crest(p[0])+low_+12]; recess(cab, TC, 's', P, 5, mat, r)
def door(xs, zlo=None, r=60, w=5.5, last=True):   # ドアの合わせ目。xs＝前から順の位置
    for i, x in enumerate(xs):
        z0 = (zlo or sill(x)+50); zt = crest(x)-30; a = WB-RA-55
        if x > a: P = [(x, zt), (x, TR+RA*.98), (lerp(x, a, .75), TR+RA*.55), (a, TR+60), (a-15, z0)]
        else: P = [(x, zt), (x-(10 if i else 0), (zt+z0)/2), (x, z0)]
        ribbon(T0, 's', P, w, r=r)
    e = min(xs[-1], WB-RA-70); ribbon(T0, 's', [(xs[0], z0), (e, z0)], w)
def handle(x, z, mat='paint', w=175):
    p, n, d = hit(T0, 's', x, z); plate(T0, 's', [(x-w*.46, z-20), (x+w*.46, z-20), (x+w*.46, z+24), (x-w*.46, z+24)], 'dark', .8, 18, 30); prim('box', p+V((0, 9, 2)), (w, 14, 22), mat, bev=6)
def number(ax, z, T=None, w=330, h=165, off=6):   # ナンバー（文字なし）
    s = 1 if ax == 'f' else -1; p, n, d = hit(T or T0, ax, 2, z); prim('box', (p.x-s*off, w/4, z), (8, w/2, h), 'plate')
def bars(zs, w, T=None, mat='dark', th=7, d=22):   # 口の中の桟。前面の丸みに沿わせる
    for z in zs:
        dx = hit(T or bvh(low), 'f', 10, z)[0].x-nose(10, z)-d; vs, fs = [], []; n = 8
        for k in range(n+1): y = w*k/n; x = nose(y, z)+max(4, dx); vs += [V((x, y, z-th/2)), V((x, y, z+th/2)), V((x+14, y, z+th/2)), V((x+14, y, z-th/2))]
        fs = [(4*k+q, 4*k+4+q, 4*k+4+(q+1) % 4, 4*k+(q+1) % 4) for k in range(n) for q in range(3)]; PARTS.append(o := mk('bar', vs, fs, mat, smooth=False)); orient(o, V((1, 0, 0)))
# ---- フォーミュラ：丸い筒をつないで1つの面にする ----
def tubeloft(K, yo=0, e=2.8, seg=44, n=110):   # K の行は [前後の割合, 上, 下, 半幅]
    t, b, w = (curve([(k[0], k[i]) for k in K]) for i in (1, 2, 3)); vs, fs = [], []; a0, a1 = K[0][0], K[-1][0]
    for i in range(n+1):
        s = lerp(a0, a1, i/n); zt, zb = t(s), b(s)
        for j in range(seg): a = 2*math.pi*j/seg; c, d = math.cos(a), math.sin(a); vs.append(V((X0+s*OL, yo+w(s)*math.copysign(abs(c)**(2/e), c), (zt+zb)/2+(zt-zb)/2*math.copysign(abs(d)**(2/e), d))))
    for i in range(n): fs += [(i*seg+j, i*seg+(j+1) % seg, (i+1)*seg+(j+1) % seg, (i+1)*seg+j) for j in range(seg)]
    fs += [tuple(range(seg)), tuple(n*seg+j for j in range(seg))]; o = mk('t', vs, fs); clean(o); return o
def fuse(os, vox=11, sm=6, mat='paint'):   # 重なった筒を1つの滑らかな面にして、右半分を取る
    for o in os[1:]: boolean(os[0], o, 'UNION')
    o = os[0]; m = o.modifiers.new('r', 'REMESH'); m.mode = 'VOXEL'; m.voxel_size = vox; m.use_smooth_shade = True; m = o.modifiers.new('s', 'SMOOTH'); m.iterations = sm; m.factor = .5
    me = bpy.data.meshes.new_from_object(o.evaluated_get(C.evaluated_depsgraph_get())); o.modifiers.clear(); o.data = me; me.materials.clear()
    for n in NAMES: me.materials.append(MAT[n])
    for p in me.polygons: p.material_index = NAMES.index(mat)
    def cut(b): r = bmesh.ops.bisect_plane(b, geom=b.verts[:]+b.edges[:]+b.faces[:], plane_co=(0, 0, 0), plane_no=(0, 1, 0), clear_inner=True); bmesh.ops.edgeloop_fill(b, edges=[e for e in r['geom_cut'] if isinstance(e, bmesh.types.BMEdge)])
    bm_do(o, cut); return o
def beginf(cfg, body, cover):
    g = globals(); base = dict(hood=[(-9e3, 300), (9e3, 300)], crest=[(-9e3, 300), (9e3, 300)], plan=[(-9e3, 300), (9e3, 300)], sill=[(-9e3, 60), (9e3, 60)], nose=(0, 2, [(0, 0), (1, 0)]), tail=(0, 2, [(0, 0), (1, 0)]), cab=[(0, 0, 0, 0, 0, 0), (1, 0, 0, 0, 0, 0)], glass=[], cabz=-900)
    setup({**base, **cfg}); g['low'] = fuse([tubeloft(*a) for a in body]); g['cab'] = fuse([tubeloft(*a) for a in cover]); g['T0'], g['TC'] = bvh(low), bvh(cab); g['TA'] = bvh(low, cab)
# ---- 半分をまとめ、面を減らし、滑らかな面の向きを元の細かい形から写して、左右に反転 ----
def centre(b):   # 中央の仕切り、見えない底の面を消す
    bmesh.ops.delete(b, geom=[f for f in b.faces if all(abs(v.co.y) < .5 for v in f.verts)], context='FACES')
def hidden(o, T):   # 相手の中に隠れて見えない面を消す
    def ins(p): h = T.ray_cast(p+V((0, 0, .01)), V((0, 0, 1))); return h[0] is not None and h[1].z > 0
    bm_do(o, lambda b: bmesh.ops.delete(b, geom=[f for f in b.faces if all(ins(V((v.co.x, max(2, v.co.y), v.co.z))) for v in f.verts)], context='FACES'))
def tri(o): bm_do(o, lambda b: bmesh.ops.triangulate(b, faces=b.faces))
def apply(o):
    dg = C.evaluated_depsgraph_get(); me = bpy.data.meshes.new_from_object(o.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg); o.modifiers.clear(); o.data = me
def copy_normals(hi, o):   # 元の面のうち、近くて向きの合う面を選び、その中で滑らかに混ぜた向きを使う
    h = hi.data; T = bvh(hi); cn = [V(n.vector) for n in h.corner_normals]; me = o.data; out = [None]*len(me.loops); hv = [v.co for v in h.vertices]
    for p in me.polygons:
        for l in p.loop_indices:
            q = me.vertices[me.loops[l].vertex_index].co; q2 = q.lerp(p.center, .02); best = None
            for loc, n, i, d in T.find_nearest_range(q2, 7):
                f = h.polygons[i]; sc = f.normal.dot(p.normal)-d*.03-(0 if f.material_index == p.material_index else .5)
                if best is None or sc > best[0]: best = (sc, loc, f)
            if best is None or best[0] < .3: out[l] = p.normal.copy(); continue
            f = best[2]; A = [hv[v] for v in f.vertices]; N = [cn[k] for k in f.loop_indices]
            r = barycentric_transform(best[1], *A, *N); out[l] = r.normalized() if r.length > .1 and r.length < 2 else f.normal.copy()
    me.normals_split_custom_set(out)
def finish(out, target=16000, save=True):
    global low
    Tc, T1 = TC, T0; hidden(low, Tc); hidden(cab, T1); bm_do(low, centre); bm_do(cab, centre); bm_do(cab, lambda b: bmesh.ops.delete(b, geom=[f for f in b.faces if all(v.co.z < CF.get('cabz', 800)+12 for v in f.verts)], context='FACES'))
    for o in (low, cab):
        bm_do(o, lambda b: bmesh.ops.dissolve_degenerate(b, edges=b.edges, dist=.3)); tri(o); hi = o.copy(); hi.data = o.data.copy(); col.objects.link(hi)
        n = len(o.data.polygons); want = target*(.36 if o is low else .15)
        for q in (hi, o): 
            C.view_layer.objects.active = q; q.data.set_sharp_from_angle(angle=math.radians(38))
        # 材質の境目と中央の線は残す
        vg = o.vertex_groups.new(name='k'); keep = {}
        for p in o.data.polygons:
            for v in p.vertices: keep.setdefault(v, set()).add(p.material_index)
        vg.add([v.index for v in o.data.vertices if len(keep.get(v.index, ())) < 2 and v.co.y > .5], 1, 'REPLACE')
        d = o.modifiers.new('d', 'DECIMATE'); d.ratio = min(1, want/n); d.vertex_group = 'k'; d.vertex_group_factor = .6
        apply(o); o.data.set_sharp_from_angle(angle=math.radians(38))
        copy_normals(hi, o)
        print(o.name, n, '->', len(o.data.polygons)); hi.hide_render = True; bpy.data.objects.remove(hi)
    for o in PARTS: bm_do(o, centre); tri(o)
    for o in [low, cab]+PARTS:
        m = o.modifiers.new('m', 'MIRROR'); m.use_axis = (False, True, False); m.use_mirror_merge = True; m.merge_threshold = .5; apply(o)
    bpy.ops.object.select_all(action='DESELECT')
    for o in [low, cab]+PARTS: o.select_set(True)
    C.view_layer.objects.active = low; bpy.ops.object.join(); car = low; car.name = 'body'
    pack(out, save)
def pack(out, save=True):   # 陰り（周りにふさがれた所の暗さ）を頂点の色に焼き、書き出す。地面も入れる
    car = low; me = car.data; Tb = bvh(car); random.seed(1); N = 72; D = []
    for i in range(N): z = 1-2*(i+.5)/N; a = i*2.39996; r = math.sqrt(1-z*z); D.append(V((r*math.cos(a), r*math.sin(a), z)))
    acc = {}
    for l in me.loops: acc.setdefault(l.vertex_index, []).append(l.index)
    ca = me.color_attributes.new('Color', 'BYTE_COLOR', 'CORNER'); nl = [V(n.vector) for n in me.corner_normals]
    memo = {}
    for v, ls in acc.items():
        for l in ls:
            n = nl[l]; key = (v, round(n.x, 1), round(n.y, 1), round(n.z, 1))
            if key not in memo:
                s = w = 0; p = me.vertices[v].co+n*4
                for d in D:
                    c = n.dot(d)
                    if c <= .05: continue
                    w += c; h = Tb.ray_cast(p, d, 900)
                    if h[0] is None: s += c*(1 if d.z > -.05 else .55 if p.z/-d.z > 500 else .3)
                memo[key] = (.18+.82*(s/w)) if w else 1
            g = memo[key]; ca.data[l].color = (g, g, g, 1)
    me.color_attributes.active_color = ca
    for v in me.vertices: v.co = v.co/1000
    me.update(); print(out.split('/')[-1], 'tri', len(me.polygons), 'verts', len(me.vertices), 'dims', [round(x, 3) for x in car.dimensions])
    if save: bpy.ops.wm.save_as_mainfile(filepath=out+'.blend')
    bpy.ops.object.select_all(action='DESELECT'); car.select_set(True)
    bpy.ops.export_scene.gltf(filepath=out+'.glb', use_selection=True, export_yup=True, export_texcoords=False, export_vertex_color='ACTIVE', export_all_vertex_colors=False, export_animations=False)
