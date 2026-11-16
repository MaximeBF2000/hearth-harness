# Issues and Improvements

This file list things I noticed while testing the tool. It lists new ideas I want to implement, or issues I want to fix.

List:

- Add an icon for the app
- Tool calls should show the response (for example the read_file should show the response in the tool call)
- The generated images should show in the chat not just in the tool call (actually the tool call should show the input and the output being the path to the image, not render the image in the tool call)
- We should be able to edit in chat the images, meaning we need a way to pass the actual images to the tool call, depending on context : for example if user says "generate an image of a house" then in another following prompt "generate the same house but at night" then the AI should be able to pass the first image as input in the generation
- Small detail but in the model picker, for vision capable models, I'd rather have an eye icon instead of the current image icon
