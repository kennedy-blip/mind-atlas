/**
 * atlas-underlay.frag — WebGL2 ambient underlay for MIND-ATLAS.
 * Decorative only: rendered on a canvas with pointer-events: none so it can
 * never intercept input. Cursor specular tracking engages only when the
 * pointer (or gyroscope) is available and permitted; reduced motion freezes
 * the time uniform. Eco-Glass caps decorative rendering at 60 FPS.
 */
#version 300 es
precision highp float;

out vec4 fragColor;

uniform vec2 u_resolution;
uniform float u_time;
uniform vec2 u_cursor;      // 0..1
uniform float u_specular;   // 0 = off (eco / no pointer), 1 = on
uniform float u_reduced;    // 1 = reduced motion (frozen field)
uniform vec3 u_bg;          // theme background
uniform vec3 u_glow;        // theme accent glow

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(a, b, u.x) + (c - a) * u.y * (1.0 - u.x) + (d - b) * u.x * u.y;
}

float fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 5; i++) {
    v += amp * noise(p);
    p = p * 2.03 + vec2(17.1, 9.3);
    amp *= 0.5;
  }
  return v;
}

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  vec2 aspect = vec2(u_resolution.x / max(u_resolution.y, 1.0), 1.0);
  float t = u_reduced > 0.5 ? 0.0 : u_time * 0.03;

  // slow ambient field
  float field = fbm(uv * 3.2 * aspect + vec2(t, -t * 0.6));
  float ridge = fbm(uv * 6.5 * aspect - vec2(t * 0.4, t * 0.25));

  // atlas "contour" banding — echoes map elevation lines
  float contour = abs(fract(field * 6.0) - 0.5);
  float lines = smoothstep(0.46, 0.5, contour) * 0.10;

  vec3 base = u_bg;
  vec3 glow = u_glow;
  vec3 col = base;
  col += glow * (0.10 + 0.16 * field);
  col += glow * lines;
  col += vec3(0.04, 0.05, 0.08) * ridge * 0.35;

  // cursor specular (only when permitted)
  if (u_specular > 0.01) {
    vec2 d = (uv - u_cursor) * aspect;
    float dist = length(d);
    float spec = exp(-dist * dist * 18.0) * 0.16 * u_specular;
    col += glow * spec;
    col += vec3(1.0) * spec * 0.25;
  }

  // subtle vignette keeps text contrast over the shader
  float vig = smoothstep(1.25, 0.35, length((uv - 0.5) * aspect));
  col *= mix(0.82, 1.0, vig);

  fragColor = vec4(col, 1.0);
}
