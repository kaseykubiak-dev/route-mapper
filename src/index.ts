export { detectVendor, type Detection } from "./parse/detect";
export { parseTable } from "./parse/table";
export { buildTopology, buildResolver, dedupeDeviceIds, type Resolution } from "./topology/build";
export { arrange, type LayoutResult } from "./layout/arrange";
export { shortenIface } from "./model/ifaceName";
export { SAMPLE_SETS, type Sample, type SampleSet } from "./samples";
export {
  SCHEMA_VERSION,
  emptyTopology,
  type Device,
  type ParseResult,
  type Protocol,
  type RouteEntry,
  type TopoEdge,
  type TopoNode,
  type Topology,
  type Vendor,
} from "./model/types";
