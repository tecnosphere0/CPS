import React from "react";
import { useRota } from "../../../hooks/useRota";
import AddShiftModal from "./AddShiftModal";
import { CoverDialog, Loading, QueryError } from "./CoverParts";

/** The form of an existing shift. It is read first: the lists do not have every field that the form saves. */
export default function EditShiftModal({ shiftId, onClose }: { shiftId: string; onClose: () => void }) {
  const query = useRota(shiftId, { staleTime: 0 });
  // Read once: a refresh while the form is open leaves what was typed alone.
  if (query.isFetchedAfterMount && query.data) return <AddShiftModal open onClose={onClose} editShift={query.data.data} />;
  return (
    <CoverDialog onClose={onClose} title="Edit shift" description="The shift is read first." footer={null}>
      {query.isError ? <QueryError query={query} text="The shift could not be loaded." /> : <Loading text="Loading the shift" />}
    </CoverDialog>
  );
}
