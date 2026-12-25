import { stopPreviewScene } from "./previewApi";

/**
 * The picture covers the whole screen, so a press anywhere on it ends it. On the document and not in
 * the page's tree: a picture whose drawing failed still has to go.
 */
export function endSceneOnPress(target: Pick<Document, "addEventListener"> = document): void {
  let ending = false;
  const end = (event: Event) => {
    event.preventDefault();
    // The press that ends it is not to come twice; once answered, another can try again.
    if (ending) return;
    ending = true;
    void stopPreviewScene().finally(() => {
      ending = false;
    });
  };
  // The release, not the press: let go over the film below, it would be that program's.
  target.addEventListener("click", end);
  target.addEventListener("auxclick", end);
  target.addEventListener("contextmenu", (event) => event.preventDefault());
}
