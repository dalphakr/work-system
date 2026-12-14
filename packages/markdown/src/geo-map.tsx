import "leaflet/dist/leaflet.css";
import type { Feature, FeatureCollection, GeoJsonObject } from "geojson";
import L from "leaflet";
import { type ReactNode, useEffect, useMemo, useRef } from "react";
import { feature } from "topojson-client";
import type { Topology } from "topojson-specification";
import land from "world-atlas/land-110m.json";

const geoJsonTypes = new Set([
  "Point",
  "MultiPoint",
  "LineString",
  "MultiLineString",
  "Polygon",
  "MultiPolygon",
  "GeometryCollection",
  "Feature",
  "FeatureCollection",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isGeoJson(value: unknown): value is GeoJsonObject {
  return isRecord(value) && geoJsonTypes.has(String(value.type));
}

function isTopology(value: unknown): value is Topology {
  return (
    isRecord(value) &&
    value.type === "Topology" &&
    isRecord(value.objects) &&
    Array.isArray(value.arcs)
  );
}

function topologyFeatures(topology: Topology): FeatureCollection {
  return {
    type: "FeatureCollection",
    features: Object.values(topology.objects).flatMap((object): Feature[] => {
      const converted = feature(topology, object);
      return converted.type === "FeatureCollection"
        ? converted.features
        : [converted];
    }),
  };
}

/** Reads a GitHub geojson or topojson block as GeoJSON. */
export function readMapSource(
  kind: "geojson" | "topojson",
  source: string,
): GeoJsonObject {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    throw new Error(`This ${kind} block isn't valid JSON.`);
  }
  let data: GeoJsonObject;
  if (kind === "geojson") {
    if (!isGeoJson(value))
      throw new Error("This geojson block has no GeoJSON type.");
    data = value;
  } else {
    if (!isTopology(value))
      throw new Error("This topojson block has no Topology objects.");
    data = topologyFeatures(value);
  }
  try {
    // Leaflet checks each geometry and its coordinates while building layers.
    L.geoJSON(data);
  } catch {
    throw new Error(`This ${kind} block has an invalid geometry.`);
  }
  return data;
}

// Natural Earth land outlines give the shapes context without a tile server.
const landShapes = isTopology(land) ? topologyFeatures(land) : undefined;

function propertyTable(properties: Record<string, unknown>) {
  const table = document.createElement("table");
  for (const [key, value] of Object.entries(properties)) {
    const row = table.insertRow();
    const name = document.createElement("th");
    name.textContent = key;
    row.append(name);
    row.insertCell().textContent =
      typeof value === "string" ? value : JSON.stringify(value);
  }
  return table;
}

function drawMap(element: HTMLElement, data: GeoJsonObject) {
  const map = L.map(element, {
    attributionControl: false,
    scrollWheelZoom: false,
    zoomSnap: 0.25,
  });
  if (landShapes)
    L.geoJSON(landShapes, {
      interactive: false,
      style: { className: "work-markdown-map-land" },
    }).addTo(map);
  const shapes = L.geoJSON(data, {
    style: { className: "work-markdown-map-shape" },
    pointToLayer: (_point, position) =>
      L.circleMarker(position, {
        radius: 6,
        className: "work-markdown-map-shape",
      }),
    onEachFeature: (item, layer) => {
      const properties: unknown = item.properties;
      if (isRecord(properties) && Object.keys(properties).length)
        layer.bindPopup(() => propertyTable(properties));
    },
  }).addTo(map);
  const bounds = shapes.getBounds();
  function fit() {
    if (bounds.isValid())
      map.fitBounds(bounds, { padding: [24, 24], maxZoom: 14 });
    else map.setView([20, 0], 1);
  }
  fit();
  return { map, fit };
}

export default function GeoMap({
  kind,
  source,
  fallback,
}: {
  kind: "geojson" | "topojson";
  source: string;
  fallback: ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null);
  const read = useMemo(() => {
    try {
      return { data: readMapSource(kind, source) };
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : "Invalid map data.",
      };
    }
  }, [kind, source]);
  const data = read.data;

  useEffect(() => {
    const element = container.current;
    if (!element || !data) return;
    const { map, fit } = drawMap(element, data);
    // A new width shows every shape again, as on first display.
    const resize = new ResizeObserver(() => {
      map.invalidateSize();
      fit();
    });
    resize.observe(element);
    return () => {
      resize.disconnect();
      map.remove();
    };
  }, [data]);

  if (!data)
    return (
      <div className="work-markdown-block-error">
        <p role="alert">{read.error}</p>
        {fallback}
      </div>
    );
  return (
    <div
      ref={container}
      className="work-markdown-map"
      role="img"
      aria-label={kind === "geojson" ? "GeoJSON map" : "TopoJSON map"}
    />
  );
}
