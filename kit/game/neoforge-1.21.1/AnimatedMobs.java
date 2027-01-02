package com.example.yourmod.client; // <- the package this file lies in

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.mojang.blaze3d.vertex.DefaultVertexFormat;
import com.mojang.blaze3d.vertex.PoseStack;
import com.mojang.blaze3d.vertex.VertexConsumer;
import com.mojang.blaze3d.vertex.VertexFormat;
import com.mojang.math.Axis;
import java.io.Reader;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.WeakHashMap;
import net.minecraft.Util;
import net.minecraft.client.Minecraft;
import net.minecraft.client.renderer.LightTexture;
import net.minecraft.client.renderer.MultiBufferSource;
import net.minecraft.client.renderer.RenderType;
import net.minecraft.client.renderer.entity.EntityRenderer;
import net.minecraft.client.renderer.entity.EntityRendererProvider;
import net.minecraft.client.renderer.texture.OverlayTexture;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.util.Mth;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.LivingEntity;
import net.neoforged.api.distmarker.Dist;
import net.neoforged.bus.api.SubscribeEvent;
import net.neoforged.fml.ModList;
import net.neoforged.fml.common.EventBusSubscriber;
import net.neoforged.neoforge.client.event.EntityRenderersEvent;
import org.joml.Matrix3f;
import org.joml.Matrix4f;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Animated creatures without GeckoLib, for NeoForge 1.21.1. This one file is all the code there is.
 *
 * A creature is drawn by this file when assets/(mod id)/animated_mobs/(entity id)/mob.json exists in the same mod.
 * It stands with its idle clip, walks as fast as it really moves, strikes when the game has it swing its arm, flinches when it is hurt, and falls when it dies.
 * Its head turns to what it looks at.
 */
@EventBusSubscriber(bus = EventBusSubscriber.Bus.MOD, value = Dist.CLIENT)
public final class AnimatedMobs extends EntityRenderer<LivingEntity> {
    private static final String FOLDER = "animated_mobs";
    /** seconds before the blow lands at which an attack begins: the game deals the damage in the moment the arm swings */
    private static final float BEFORE_HIT = .22F;
    /** seconds of the soft change into an attack or a flinch, and out of it */
    private static final float INTO = .09F, OUT = .22F;
    private static final Logger LOG = LoggerFactory.getLogger("AnimatedMobs");

    private final ResourceLocation id;
    private Mob mob;
    private boolean broken;
    private final Map<LivingEntity, State> states = new WeakHashMap<>();
    /** reused from creature to creature, everything here happens on the render thread */
    private float[] pose = new float[0], other = new float[0], places = new float[0];
    private final float[] root = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0}, m = new float[9], p = new float[12];

    public AnimatedMobs(EntityRendererProvider.Context context, ResourceLocation id) { super(context); this.id = id; }

    // ---------------------------------------------------------------- hooking into the game

    @SubscribeEvent
    @SuppressWarnings("unchecked")
    public static void onRenderers(EntityRenderersEvent.RegisterRenderers event) {
        String self = AnimatedMobs.class.getName().replace('.', '/') + ".class";
        int found = 0;
        for (EntityType<?> type : BuiltInRegistries.ENTITY_TYPE) {
            ResourceLocation id = BuiltInRegistries.ENTITY_TYPE.getKey(type);
            if (!has(id.getNamespace(), "assets/" + id.getNamespace() + "/" + FOLDER + "/" + id.getPath() + "/mob.json") || !has(id.getNamespace(), self)) continue;
            event.registerEntityRenderer((EntityType<LivingEntity>) type, context -> new AnimatedMobs(context, id));
            LOG.info("Animated creature: {}", id);
            found++;
        }
        if (found == 0) LOG.warn("No animated creature found. The folder has to be assets/<mod id>/{}/<entity id>/ with mob.json and texture.png in it", FOLDER);
    }

    private static boolean has(String mod, String path) {
        var info = ModList.get().getModFileById(mod);
        return info != null && Files.exists(info.getFile().findResource(path.split("/")));
    }

    private ResourceLocation file(String name) { return ResourceLocation.fromNamespaceAndPath(id.getNamespace(), FOLDER + "/" + id.getPath() + "/" + name); }

    @Override public ResourceLocation getTextureLocation(LivingEntity entity) { return file("texture.png"); }

    /** null when its files are broken. The game makes a new renderer whenever resources are reloaded */
    private Mob mob() {
        if (mob != null || broken) return mob;
        try (Reader in = Minecraft.getInstance().getResourceManager().getResource(file("mob.json")).orElseThrow().openAsReader()) {
            mob = new Mob(JsonParser.parseReader(in).getAsJsonObject(), file("texture.png"));
            shadowRadius = mob.shadow;
        } catch (Exception e) {
            broken = true;
            LOG.error("{} can't be drawn, its mob.json is broken", id, e);
        }
        return mob;
    }

    private static float[] floats(JsonArray a) {
        float[] out = new float[a.size()];
        for (int i = 0; i < out.length; i++) out[i] = a.get(i).getAsFloat();
        return out;
    }

    private static int[] ints(JsonArray a) {
        int[] out = new int[a.size()];
        for (int i = 0; i < out.length; i++) out[i] = a.get(i).getAsInt();
        return out;
    }

    /** the paint of a bone's faces: four corners, the direction, the place on the sheet */
    private static final class Faces {
        /** side: 0 may be left out in the inventory when it looks away, 1 always, 2 and 3 the two sides of a plane with two pictures; 4 is added for planes */
        final int count; final float[] corners, normals, uv; final int[] base, glow, side;

        Faces(float[] q, float texelU, float texelV) {
            count = q.length / 26; corners = new float[count * 12]; normals = new float[count * 3]; uv = new float[count * 8];
            base = new int[count]; glow = new int[count]; side = new int[count];
            for (int f = 0; f < count; f++) {
                int at = f * 26;
                System.arraycopy(q, at, corners, f * 12, 12); System.arraycopy(q, at + 12, normals, f * 3, 3);
                for (int axis = 0; axis < 2; axis++) { // a hair inside, so that no neighbour on the sheet shows at the rim
                    float lo = Float.MAX_VALUE, hi = -Float.MAX_VALUE;
                    for (int c = 0; c < 4; c++) { float v = q[at + 15 + c * 2 + axis]; lo = Math.min(lo, v); hi = Math.max(hi, v); }
                    for (int c = 0; c < 4; c++) { float v = q[at + 15 + c * 2 + axis]; uv[f * 8 + c * 2 + axis] = (v + (v == lo ? .02F : -.02F)) * (axis == 0 ? texelU : texelV); }
                }
                base[f] = (int) q[at + 23]; glow[f] = (int) q[at + 24]; side[f] = (int) q[at + 25];
            }
        }
    }

    private static final class Track {
        final int bone, channel; final float[] times, values; final boolean[] curved;

        Track(JsonObject o) {
            bone = o.get("bone").getAsInt(); channel = o.get("channel").getAsInt(); times = floats(o.getAsJsonArray("times")); values = floats(o.getAsJsonArray("values"));
            int[] c = ints(o.getAsJsonArray("curved")); curved = new boolean[c.length];
            for (int i = 0; i < c.length; i++) curved[i] = c[i] == 1;
        }

        float at(float t, int axis) {
            int lo = 0, hi = times.length; // the first key after t
            while (lo < hi) { int mid = (lo + hi) >>> 1; if (times[mid] > t) hi = mid; else lo = mid + 1; }
            if (lo == 0) return values[axis];
            if (lo == times.length) return values[(lo - 1) * 3 + axis];
            float a = values[(lo - 1) * 3 + axis], b = values[lo * 3 + axis], k = (t - times[lo - 1]) / (times[lo] - times[lo - 1]);
            if (times[lo] - times[lo - 1] < .002F) return a; // meant as a switch: nothing in between
            if (!curved[lo]) return a + (b - a) * k;
            float before = lo > 1 ? values[(lo - 2) * 3 + axis] : a, after = lo + 1 < times.length ? values[(lo + 1) * 3 + axis] : b;
            return .5F * (2 * a + (b - before) * k + (2 * before - 5 * a + 4 * b - after) * k * k + (3 * a - before - 3 * b + after) * k * k * k);
        }
    }

    private static final class Clip {
        /** hit: the second a blow lands, or -1. stride: how far the ground goes by in one round of a walk, in blocks, or 0 */
        final float length, hit, stride; final boolean loop; final Track[] tracks;

        Clip(JsonObject o) {
            length = o.get("length").getAsFloat(); hit = o.has("hit") ? o.get("hit").getAsFloat() : -1; stride = o.has("stride") ? o.get("stride").getAsFloat() / 16 : 0; loop = o.has("loop");
            List<Track> list = new ArrayList<>(); o.getAsJsonArray("tracks").forEach(t -> list.add(new Track(t.getAsJsonObject()))); tracks = list.toArray(new Track[0]);
        }

        static Clip[] all(JsonObject clips, String name) {
            if (!clips.has(name)) return new Clip[0];
            List<Clip> list = new ArrayList<>(); clips.getAsJsonArray(name).forEach(c -> list.add(new Clip(c.getAsJsonObject())));
            return list.toArray(new Clip[0]);
        }
    }

    private static final class Mob {
        final int bones, head; final int[] parent; final float[] pivot, rest; final Faces[] faces; final int[][] sprites; final int[] timeline; final float texelU, texelV, shadow;
        final Clip[] idle, walk, attack, hurt, death; final RenderType body, light; final boolean glows;

        Mob(JsonObject o, ResourceLocation texture) {
            int[] size = ints(o.getAsJsonArray("texture")); texelU = 1F / size[0]; texelV = 1F / size[1]; timeline = ints(o.getAsJsonArray("timeline")); head = o.get("head").getAsInt(); shadow = o.get("shadow").getAsFloat();
            JsonArray list = o.getAsJsonArray("sprites"); sprites = new int[list.size()][];
            for (int i = 0; i < sprites.length; i++) sprites[i] = ints(list.get(i).getAsJsonArray());
            list = o.getAsJsonArray("bones"); bones = list.size(); parent = new int[bones]; pivot = new float[bones * 3]; rest = new float[bones * 9]; faces = new Faces[bones]; boolean lit = false;
            for (int i = 0; i < bones; i++) {
                JsonObject b = list.get(i).getAsJsonObject(); parent[i] = b.get("parent").getAsInt();
                System.arraycopy(floats(b.getAsJsonArray("pivot")), 0, pivot, i * 3, 3); System.arraycopy(floats(b.getAsJsonArray("rotation")), 0, rest, i * 9, 3);
                rest[i * 9 + 6] = rest[i * 9 + 7] = rest[i * 9 + 8] = 1;
                faces[i] = new Faces(floats(b.getAsJsonArray("quads")), texelU, texelV);
                for (int g : faces[i].glow) lit |= g >= 0;
            }
            glows = lit; JsonObject clips = o.getAsJsonObject("animations");
            idle = Clip.all(clips, "idle"); walk = Clip.all(clips, "walk"); attack = Clip.all(clips, "attack"); hurt = Clip.all(clips, "hurt"); death = Clip.all(clips, "death");
            body = o.get("translucent").getAsBoolean() ? RenderType.entityTranslucent(texture) : RenderType.entityCutoutNoCull(texture); light = Light.of(texture);
        }

        /** out: turn, shift and size of every bone at this second of the clip */
        void pose(Clip clip, float second, float[] out) {
            System.arraycopy(rest, 0, out, 0, rest.length);
            if (clip == null) return;
            if (clip.loop) second %= clip.length;
            for (Track t : clip.tracks) {
                int at = t.bone * 9 + t.channel * 3;
                for (int axis = 0; axis < 3; axis++) { float v = t.at(Math.min(second, clip.length), axis); if (t.channel == 0) out[at + axis] += v; else out[at + axis] = v; }
            }
        }
    }

    /** paint that is its own light: the plain colour of the texture, whatever the light around it */
    private static final class Light extends RenderType {
        private Light(String name, VertexFormat format, VertexFormat.Mode mode, int size, boolean crumbling, boolean sort, Runnable on, Runnable off) { super(name, format, mode, size, crumbling, sort, on, off); }

        static RenderType of(ResourceLocation texture) {
            return create("animated_mob_light", DefaultVertexFormat.NEW_ENTITY, VertexFormat.Mode.QUADS, 1536, false, true, CompositeState.builder()
                .setShaderState(RENDERTYPE_EYES_SHADER).setTextureState(new TextureStateShard(texture, false, false)).setTransparencyState(TRANSLUCENT_TRANSPARENCY)
                .setCullState(NO_CULL).setWriteMaskState(COLOR_WRITE).createCompositeState(false));
        }
    }

    // ---------------------------------------------------------------- what it is doing

    /** one creature in the world */
    private static final class State {
        long seen = -1; double x, z; float speed, walked, acting, begun, dying; int strikes, hurtTime, swingTime; boolean swinging; Clip act;
        final float offset = (float) Math.random() * 7;
    }

    private static void mix(float[] to, float[] from, float weight) {
        for (int i = 0; i < to.length; i++) {
            float step = from[i] - to[i];
            if (i % 9 < 3) step -= 360 * Math.round(step / 360);
            to[i] += step * weight;
        }
    }

    /** the pose of this moment, into this.pose */
    private void act(Mob mob, LivingEntity entity, float partial) {
        State s = states.computeIfAbsent(entity, e -> new State());
        long now = Util.getMillis(); boolean paused = Minecraft.getInstance().isPaused(); float dt = s.seen < 0 || paused ? 0 : Math.min(.25F, (now - s.seen) / 1000F); s.seen = now;
        double x = Mth.lerp(partial, entity.xo, entity.getX()), z = Mth.lerp(partial, entity.zo, entity.getZ());
        float gone = dt == 0 ? 0 : (float) Math.sqrt((x - s.x) * (x - s.x) + (z - s.z) * (z - s.z)); s.x = x; s.z = z;
        if (gone > 2) gone = 0; // it was put elsewhere
        if (dt > 0) s.speed += (gone / dt - s.speed) * (1 - (float) Math.exp(-dt / .1F));
        float size = entity.getScale() * entity.getAgeScale(), time = now % 3600000L / 1000F + s.offset;

        mob.pose(mob.idle.length > 0 ? mob.idle[0] : null, time, pose);
        if (mob.walk.length > 0) {
            Clip walk = mob.walk[0]; float pace = walk.stride > 0 ? walk.stride * size : walk.length * 2.2F * size; // blocks in one round
            s.walked = (s.walked + gone / pace * walk.length) % walk.length;
            float much = Mth.clamp(s.speed / (.35F * pace / walk.length), 0, 1);
            if (much > 0) { mob.pose(walk, s.walked, other); mix(pose, other, much * much * (3 - 2 * much)); }
        }
        // a new swing of the arm, a new wound
        boolean swings = entity.swinging && (!s.swinging || entity.swingTime < s.swingTime), wounded = entity.hurtTime > s.hurtTime;
        s.swinging = entity.swinging; s.swingTime = entity.swingTime; s.hurtTime = entity.hurtTime;
        boolean striking = s.act != null && s.act.hit >= 0 && s.acting < s.act.length * .7F;
        if (swings && mob.attack.length > 0) { s.act = mob.attack[s.strikes++ % mob.attack.length]; s.acting = s.act.hit >= 0 ? Math.max(0, s.act.hit - BEFORE_HIT) : 0; s.dying = 0; s.begun = s.acting; }
        else if (wounded && mob.hurt.length > 0 && !striking) { s.act = mob.hurt[0]; s.acting = s.begun = 0; }
        if (s.act != null) {
            s.acting += dt;
            if (s.acting >= s.act.length) s.act = null;
            else { float weight = Math.min(1, Math.min((s.acting - s.begun) / INTO, (s.act.length - s.acting) / OUT)); mob.pose(s.act, s.acting, other); mix(pose, other, weight * weight * (3 - 2 * weight)); }
        }
        boolean dead = entity.isDeadOrDying();
        if (mob.head >= 0 && !dead) { // the model looks north, its turns count to the left and up
            float yaw = Mth.wrapDegrees(Mth.rotLerp(partial, entity.yHeadRotO, entity.yHeadRot) - Mth.rotLerp(partial, entity.yBodyRotO, entity.yBodyRot));
            pose[mob.head * 9] -= Mth.lerp(partial, entity.xRotO, entity.getXRot()) * .8F; pose[mob.head * 9 + 1] -= Mth.clamp(yaw, -75, 75);
        }
        if (dead && mob.death.length > 0) { s.dying += dt; mob.pose(mob.death[0], s.dying, other); mix(pose, other, Math.min(1, s.dying / .12F)); } else s.dying = 0;
    }

    // ---------------------------------------------------------------- drawing

    @Override public void render(LivingEntity entity, float yaw, float partial, PoseStack stack, MultiBufferSource buffers, int light) {
        Mob mob = mob();
        if (mob != null) {
            if (pose.length != mob.bones * 9) { pose = new float[mob.bones * 9]; other = new float[mob.bones * 9]; places = new float[mob.bones * STEP]; }
            act(mob, entity, partial);
            Minecraft game = Minecraft.getInstance(); boolean hidden = entity.isInvisible(), ghost = hidden && game.player != null && !entity.isInvisibleTo(game.player);
            stack.pushPose();
            float size = entity.getScale() * entity.getAgeScale();
            stack.scale(size, size, size);
            stack.mulPose(Axis.YP.rotationDegrees(180 - Mth.rotLerp(partial, entity.yBodyRotO, entity.yBodyRot)));
            if (entity.isDeadOrDying() && mob.death.length == 0) stack.mulPose(Axis.ZP.rotationDegrees(Math.min(1, (float) Math.sqrt(Math.max(0, entity.deathTime + partial - 1) / 20 * 1.6F)) * 90));
            place(mob, stack.last().pose(), stack.last().normal());
            int frame = mob.timeline[(int) (Util.getMillis() / 50 % mob.timeline.length)], overlay = OverlayTexture.pack(OverlayTexture.u(0), OverlayTexture.v(entity.hurtTime > 0 || entity.deathTime > 0));
            if (!hidden || ghost) {
                draw(mob, buffers.getBuffer(mob.body), false, frame, light, overlay);
                if (mob.glows) draw(mob, buffers.getBuffer(mob.light), true, frame, LightTexture.FULL_BRIGHT, OverlayTexture.NO_OVERLAY);
            }
            stack.popPose();
        }
        super.render(entity, yaw, partial, stack, buffers, light);
    }

    /** for each bone: 0..11 its place in the model, 12..23 its place on the screen side, 24..32 the turn of the directions, 33 whether it is mirrored, 34 whether it can be seen */
    private static final int STEP = 35;

    /** a, n: the space all this hangs in. */
    private void place(Mob w, Matrix4f a, Matrix3f n) {
        float[] o = places;
        for (int b = 0; b < w.bones; b++) {
            int at = b * STEP, k = b * 9, up = w.parent[b] < 0 ? 0 : w.parent[b] * STEP; float[] u = w.parent[b] < 0 ? root : o; float px = w.pivot[b * 3], py = w.pivot[b * 3 + 1], pz = w.pivot[b * 3 + 2];
            double rx = Math.toRadians(pose[k]), ry = Math.toRadians(pose[k + 1]), rz = Math.toRadians(pose[k + 2]);
            float cx = (float) Math.cos(rx), sx = (float) Math.sin(rx), cy = (float) Math.cos(ry), sy = (float) Math.sin(ry), cz = (float) Math.cos(rz), sz = (float) Math.sin(rz);
            float x = pose[k + 6], y = pose[k + 7], z = pose[k + 8];
            m[0] = cz * cy * x; m[1] = (cz * sy * sx - sz * cx) * y; m[2] = (cz * sy * cx + sz * sx) * z;
            m[3] = sz * cy * x; m[4] = (sz * sy * sx + cz * cx) * y; m[5] = (sz * sy * cx - cz * sx) * z;
            m[6] = -sy * x; m[7] = cy * sx * y; m[8] = cy * cx * z;
            float tx = px + pose[k + 3] - (m[0] * px + m[1] * py + m[2] * pz), ty = py + pose[k + 4] - (m[3] * px + m[4] * py + m[5] * pz), tz = pz + pose[k + 5] - (m[6] * px + m[7] * py + m[8] * pz);
            for (int r = 0; r < 3; r++) {
                int q = at + r * 4; float e = u[up + r * 4], v = u[up + r * 4 + 1], s = u[up + r * 4 + 2];
                o[q] = e * m[0] + v * m[3] + s * m[6]; o[q + 1] = e * m[1] + v * m[4] + s * m[7]; o[q + 2] = e * m[2] + v * m[5] + s * m[8]; o[q + 3] = e * tx + v * ty + s * tz + u[up + r * 4 + 3];
            }
            float a0 = o[at], a1 = o[at + 1], a2 = o[at + 2], b0 = o[at + 4], b1 = o[at + 5], b2 = o[at + 6], c0 = o[at + 8], c1 = o[at + 9], c2 = o[at + 10];
            o[at + 34] = a0 * a0 + a1 * a1 + a2 * a2 + b0 * b0 + b1 * b1 + b2 * b2 + c0 * c0 + c1 * c1 + c2 * c2 < 1e-5F ? 0 : 1;
            // directions turn with the cofactors, that stays right when a bone is squeezed or mirrored
            float d0 = b1 * c2 - b2 * c1, d1 = b2 * c0 - b0 * c2, d2 = b0 * c1 - b1 * c0, e0 = a2 * c1 - a1 * c2, e1 = a0 * c2 - a2 * c0, e2 = a1 * c0 - a0 * c1, f0 = a1 * b2 - a2 * b1, f1 = a2 * b0 - a0 * b2, f2 = a0 * b1 - a1 * b0;
            float sign = a0 * d0 + a1 * d1 + a2 * d2 < 0 ? -1 : 1;
            direction(o, at + 24, n.m00, n.m10, n.m20, sign, d0, d1, d2, e0, e1, e2, f0, f1, f2);
            direction(o, at + 27, n.m01, n.m11, n.m21, sign, d0, d1, d2, e0, e1, e2, f0, f1, f2);
            direction(o, at + 30, n.m02, n.m12, n.m22, sign, d0, d1, d2, e0, e1, e2, f0, f1, f2);
            row(o, at + 12, at, a.m00(), a.m10(), a.m20(), a.m30()); row(o, at + 16, at, a.m01(), a.m11(), a.m21(), a.m31());
            row(o, at + 20, at, a.m02(), a.m12(), a.m22(), a.m32());
            o[at + 33] = a.determinant3x3() < 0 ? -sign : sign;
        }
    }

    private static void row(float[] o, int to, int at, float x, float y, float z, float w) {
        for (int c = 0; c < 4; c++) o[to + c] = (x * o[at + c] + y * o[at + 4 + c] + z * o[at + 8 + c]) / 16;
        o[to + 3] += w;
    }

    private static void direction(float[] o, int to, float x, float y, float z, float sign, float d0, float d1, float d2, float e0, float e1, float e2, float f0, float f1, float f2) {
        o[to] = sign * (x * d0 + y * e0 + z * f0); o[to + 1] = sign * (x * d1 + y * e1 + z * f1); o[to + 2] = sign * (x * d2 + y * e2 + z * f2);
    }

    private void draw(Mob w, VertexConsumer out, boolean glow, int frame, int light, int overlay) {
        float[] o = places;
        for (int b = 0; b < w.bones; b++) {
            int at = b * STEP; Faces f = w.faces[b];
            if (o[at + 34] == 0) continue;
            int[] which = glow ? f.glow : f.base;
            for (int i = 0; i < f.count; i++) {
                if (which[i] < 0) continue;
                int[] places = w.sprites[which[i]]; int s = places.length == 2 ? 0 : frame * 2;
                if (places[s] < 0) continue; // nothing painted there in this frame
                for (int c = 0; c < 4; c++) {
                    float x = f.corners[i * 12 + c * 3], y = f.corners[i * 12 + c * 3 + 1], z = f.corners[i * 12 + c * 3 + 2];
                    p[c * 3] = o[at + 12] * x + o[at + 13] * y + o[at + 14] * z + o[at + 15]; p[c * 3 + 1] = o[at + 16] * x + o[at + 17] * y + o[at + 18] * z + o[at + 19]; p[c * 3 + 2] = o[at + 20] * x + o[at + 21] * y + o[at + 22] * z + o[at + 23];
                }
                int side = f.side[i]; boolean towards = true;
                if (side > 1) {
                    float ax = p[3] - p[0], ay = p[4] - p[1], az = p[5] - p[2], bx = p[9] - p[0], by = p[10] - p[1], bz = p[11] - p[2], nz = ax * by - ay * bx;
                    float to = -((ay * bz - az * by) * p[0] + (az * bx - ax * bz) * p[1] + nz * p[2]); // seen from the front or from the eye at 0,0,0
                    towards = to * o[at + 33] >= 0;
                    if (!towards && (side == 0 || side >= 6)) continue;
                }
                float ox = f.normals[i * 3], oy = f.normals[i * 3 + 1], oz = f.normals[i * 3 + 2];
                float nx = o[at + 24] * ox + o[at + 25] * oy + o[at + 26] * oz, ny = o[at + 27] * ox + o[at + 28] * oy + o[at + 29] * oz, nz = o[at + 30] * ox + o[at + 31] * oy + o[at + 32] * oz;
                float length = (float) Math.sqrt(nx * nx + ny * ny + nz * nz);
                if (length < 1e-9F) { ny = 1; length = 1; }
                if (!towards && side >= 4) length = -length; // a plane is lit on the side one sees
                nx /= length; ny /= length; nz /= length; float du = places[s] * w.texelU, dv = places[s + 1] * w.texelV;
                for (int c = 0; c < 4; c++) {
                    out.addVertex(p[c * 3], p[c * 3 + 1], p[c * 3 + 2], -1, f.uv[i * 8 + c * 2] + du, f.uv[i * 8 + c * 2 + 1] + dv, overlay, light, nx, ny, nz);
                }
            }
        }
    }
}
